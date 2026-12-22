import { realpathSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

type ToolContext = {
  signal?: AbortSignal;
  directory?: string;
  cwd?: string;
};

type ToolInfo = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options?: { namespace?: string; codemode?: boolean };
  execute: (
    input: AgyInput,
    context: ToolContext,
  ) => Promise<{ content: string; metadata?: Record<string, unknown> }>;
};

type CommandInvocation = {
  sessionID: string;
  prompt: { text?: string; [key: string]: unknown };
  delivery?: "steer" | "queue";
};

type CommandInfo = {
  name: string;
  description: string;
  execute: (input: CommandInvocation) => Promise<void>;
};

type SkillInfo = {
  id: string;
  name: string;
  description: string;
  path: string;
  content: string;
};

type Editor<T> = {
  add(item: T): void;
  get?(id: string): T | undefined;
  update?(id: string, fn: (item: T) => void): void;
};

type Context = {
  directory?: string;
  location?: { directory?: string };
  tool?: { transform(fn: (editor: Editor<ToolInfo>) => void): Promise<unknown> };
  command?: {
    transform(fn: (editor: Editor<CommandInfo>) => void): Promise<unknown>;
  };
  skill?: {
    transform(fn: (editor: Editor<SkillInfo>) => void): Promise<unknown>;
  };
  session?: {
    prompt(input: Record<string, unknown>): Promise<unknown>;
  };
};

const TIER_MODEL = {
  "claude-sonnet-5-5-hi": "Claude Sonnet 5.5 (High)",
  "claude-sonnet-5-5-med": "Claude Sonnet 5.5 (Medium)",
  "claude-sonnet-5-5-lo": "Claude Sonnet 5.5 (Low)",
  "claude-opus-5-5-hi": "Claude Opus 5.5 (High)",
  "claude-opus-5-5-med": "Claude Opus 5.5 (Medium)",
  "claude-opus-5-5-lo": "Claude Opus 5.5 (Low)",
  "neon-4-xhigh": "Gemini Neon (XHigh)",
  "neon-4-hi": "Gemini Neon (High)",
  "neon-4-med": "Gemini Neon (Medium)",
  "neon-4-lo": "Gemini Neon (Low)",
  "carbon-4-hi": "Gemini Carbon (High)",
  "carbon-4-med": "Gemini Carbon (Medium)",
  "carbon-4-lo": "Gemini Carbon (Low)",
  "helium-xhigh": "Gemini Helium (XHigh)",
  "helium-hi": "Gemini Helium (High)",
  "helium-med": "Gemini Helium (Medium)",
  "helium-lo": "Gemini Helium (Low)",
  "hydrogen-4-xhigh": "Gemini Hydrogen (XHigh)",
  "hydrogen-4-hi": "Gemini Hydrogen (High)",
  "hydrogen-4-med": "Gemini Hydrogen (Medium)",
  "hydrogen-4-lo": "Gemini Hydrogen (Low)",
  "orchestrator-neon": "Orchestrator (Neon)",
  "orchestrator-carbon": "Orchestrator (Carbon)",
} as const;

type Tier = keyof typeof TIER_MODEL;

type AgyInput = {
  prompt: string;
  tier?: Tier;
  model?: string;
  dir?: string;
  project?: string;
  timeout?: string | number;
  sandbox?: boolean;
  yolo?: boolean;
  continue?: boolean;
  conversation?: string;
};

const DEFAULT_TIER: Tier = "neon-4-hi";
const MAX_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const MAX_STDOUT_BYTES = 100_000;
const MAX_STDERR_BYTES = 2_000;
const MAX_STDERR_CAPTURE_BYTES = 64_000;
const LOG_TAIL_BYTES = 65_536;
const KILL_GRACE_MS = 2_000;

const CHILD_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "NO_COLOR",
  "FORCE_COLOR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
] as const;

const CONVERSATION_ID_RE =
  /^(?:ses_[A-Za-z0-9_-]{4,64}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9][A-Za-z0-9_-]{5,63})$/;

const CONVERSATION_PATTERNS: readonly RegExp[] = [
  /conversationID\s*=\s*"([^"\s]+)"/gi,
  /conversationID\s*=\s*(\S+)/gi,
  /\bconversation\s*=\s*"([^"\s]+)"/gi,
  /\bconversation\s*=\s*(\S+)/gi,
  /Conversation using project ID:\s*(\S+)/gi,
  /conversation\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
];

class AgyError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AgyError";
  }
}

function scrubSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(
      /(?:\b[A-Za-z0-9_]*key["']?\s*[:=]\s*)?["']?\s*-----BEGIN[A-Z ]*-----[\s\S]*?-----END [A-Z ]+-----["']?/gi,
      "[REDACTED]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, "[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{6,}/g, "[REDACTED]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{6,}/g, "[REDACTED]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{22,}/g, "[REDACTED]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{4,}/g, "[REDACTED]")
    .replace(
      /\b(password|passwd|pwd|token|secret|api_key|apikey|access_key|private_key|client_secret|[A-Z0-9_]+_(?:KEY|TOKEN|SECRET|PASSWORD))["']?\s*[:=]\s*["']?[^\s"']+["']?/gi,
      (_match, name: string) => `${name}=[REDACTED]`,
    );
}

function isValidConversationId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  if (id.startsWith("-") || id.includes("..")) return false;
  if (/[\s"'/\\<>]/.test(id)) return false;
  return CONVERSATION_ID_RE.test(id);
}

function parseConversationIdFromLog(log: string): string | undefined {
  if (!log) return undefined;
  for (const pattern of CONVERSATION_PATTERNS) {
    let found: string | undefined;
    for (const match of log.matchAll(pattern)) {
      const cleaned = match[1]?.replace(
        /^[.,;:)\]}"'!?<>]+|[.,;:)\]}"'!?<>]+$/g,
        "",
      );
      if (cleaned && isValidConversationId(cleaned)) found = cleaned;
    }
    if (found) return found;
  }
  return undefined;
}

function buildChildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of CHILD_ENV_ALLOWLIST) {
    const value = process.env[name];
    if (typeof value === "string") env[name] = value;
  }
  return env;
}

function canonicalDir(dir: string, label: string): string {
  try {
    return realpathSync(path.resolve(dir));
  } catch {
    throw new AgyError(`${label} is not an existing directory: ${dir}`, "DIR_NOT_ALLOWED", {
      dir,
    });
  }
}

function confinedDir(dir: string, workspaceRoot: string): string {
  if (typeof dir !== "string" || dir.length === 0) {
    throw new AgyError("dir must be a non-empty string", "DIR_NOT_ALLOWED", { dir });
  }
  if (dir.startsWith("-") || dir.includes("\0")) {
    throw new AgyError("dir must not be flag-like or contain NUL", "DIR_NOT_ALLOWED", {
      dir,
    });
  }
  const real = canonicalDir(path.isAbsolute(dir) ? dir : path.resolve(workspaceRoot, dir), "dir");
  if (real !== workspaceRoot && !real.startsWith(workspaceRoot + path.sep)) {
    throw new AgyError(`dir is outside the approved workspace: ${dir}`, "DIR_NOT_ALLOWED", {
      dir,
      workspaceRoot,
    });
  }
  return real;
}

function assertNotFlagLike(name: string, value: string | undefined): void {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length === 0) {
    throw new AgyError(`${name} must be a non-empty string`, "INVALID_ARGUMENT", {
      argument: name,
    });
  }
  if (value.startsWith("-") || value.includes("\0")) {
    throw new AgyError(
      `${name} must not be flag-like or contain NUL`,
      "INVALID_ARGUMENT",
      { argument: name },
    );
  }
}

function parseDurationMs(timeout: string): number {
  const m = timeout.match(/^(\d+)(h|m|s|ms)$/);
  if (!m) return 15 * 60_000;
  const n = Number(m[1]);
  if (m[2] === "h") return n * 3_600_000;
  if (m[2] === "m") return n * 60_000;
  if (m[2] === "s") return n * 1_000;
  return n;
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms >= 60_000) return `${Math.ceil(ms / 60_000)}m`;
  return `${Math.ceil(ms / 1_000)}s`;
}

function normalizeTimeout(raw: string | number | undefined): string {
  if (raw == null) return "15m";
  let result: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) {
      throw new AgyError(`invalid timeout: ${JSON.stringify(raw)}`, "INVALID_TIMEOUT", {
        value: raw,
      });
    }
    result = formatMs(raw);
  } else if (typeof raw === "string") {
    const s = raw.trim();
    if (/^[1-9]\d*$/.test(s)) {
      result = formatMs(Number(s));
    } else if (/^[1-9]\d*\s*(h|m|s|ms)$/i.test(s)) {
      result = s.replace(/\s+/g, "").toLowerCase();
    } else {
      throw new AgyError(`invalid timeout: ${JSON.stringify(raw)}`, "INVALID_TIMEOUT", {
        value: raw,
      });
    }
  } else {
    throw new AgyError(`invalid timeout: ${JSON.stringify(raw)}`, "INVALID_TIMEOUT", {
      value: raw,
    });
  }
  return parseDurationMs(result) > MAX_TIMEOUT_MS ? "4h" : result;
}

function suggestedNextTimeout(durationMs: number, used: string): string {
  const next = Math.max(
    Math.ceil(durationMs * 1.5),
    Math.ceil(parseDurationMs(used) * 2),
    15 * 60_000,
  );
  return formatMs(Math.min(next, MAX_TIMEOUT_MS));
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  max: number,
): Promise<{ text: string; dropped: number }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let dropped = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    const room = max - kept;
    if (room <= 0) {
      dropped += value.byteLength;
      continue;
    }
    const slice = value.byteLength > room ? value.subarray(0, room) : value;
    chunks.push(slice);
    kept += slice.byteLength;
    dropped += value.byteLength - slice.byteLength;
  }
  const merged = new Uint8Array(kept);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(merged), dropped };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}

function terminateChild(proc: ReturnType<typeof Bun.spawn>): void {
  const send = (sig: NodeJS.Signals) => {
    try {
      proc.kill(sig);
    } catch {
      // already exited
    }
  };
  send("SIGTERM");
  const timer = setTimeout(() => send("SIGKILL"), KILL_GRACE_MS);
  timer.unref?.();
  proc.exited.then(
    () => clearTimeout(timer),
    () => clearTimeout(timer),
  );
}

async function readConvIdFromLog(logFile: string): Promise<string | undefined> {
  try {
    const file = Bun.file(logFile);
    const start = Math.max(0, file.size - LOG_TAIL_BYTES);
    const content = await file.slice(start, file.size).text();
    return parseConversationIdFromLog(content);
  } catch {
    return undefined;
  }
}

function classifyError(stderr: string, exitCode: number): AgyError | null {
  if (exitCode === 124 || exitCode === 143) {
    return new AgyError("agy print timeout", "TIMEOUT", { exitCode });
  }
  const blob = stderr.toLowerCase();
  if (
    blob.includes("quota") ||
    blob.includes("rate limit") ||
    blob.includes("resource exhausted")
  ) {
    return new AgyError("agy quota or rate limit exceeded", "QUOTA_EXHAUSTED", {
      exitCode,
    });
  }
  if (
    blob.includes("unauthenticated") ||
    blob.includes("unauthorized") ||
    blob.includes("sign in") ||
    blob.includes("authenticate")
  ) {
    return new AgyError(
      "agy not authenticated — run `agy` once interactively",
      "AUTH_REQUIRED",
      { exitCode },
    );
  }
  if (
    blob.includes("timed out") ||
    blob.includes("deadline exceeded") ||
    blob.includes("print-timeout")
  ) {
    return new AgyError("agy print timeout", "TIMEOUT", { exitCode });
  }
  if (
    blob.includes("is not recognized as a known model") ||
    blob.includes("available models")
  ) {
    return new AgyError(
      "agy model not found — run `agy models` to see available models",
      "MODEL_NOT_FOUND",
      { exitCode },
    );
  }
  if (
    blob.includes("command not found") ||
    blob.includes("agy: not found") ||
    blob.includes("enoent")
  ) {
    return new AgyError("agy CLI not found on PATH", "AGY_NOT_FOUND", { exitCode });
  }
  return null;
}

async function runAgy(
  input: AgyInput,
  workspaceRootRaw: string,
  signal?: AbortSignal,
) {
  if (typeof input?.prompt !== "string" || input.prompt.length === 0) {
    throw new AgyError("prompt must be a non-empty string", "INVALID_ARGUMENT");
  }
  if (input.tier !== undefined && !Object.hasOwn(TIER_MODEL, input.tier)) {
    throw new AgyError(`Unknown tier: ${String(input.tier)}`, "INVALID_TIER");
  }
  assertNotFlagLike("model", input.model);
  assertNotFlagLike("project", input.project);

  if (input.continue && input.conversation) {
    throw new AgyError(
      "pass either continue or conversation, not both",
      "INVALID_ARGS",
    );
  }
  if (input.conversation !== undefined) {
    assertNotFlagLike("conversation", input.conversation);
    if (!isValidConversationId(input.conversation)) {
      throw new AgyError("Invalid conversation ID", "INVALID_CONVERSATION_ID");
    }
  }

  const workspaceRoot = canonicalDir(
    process.env.AGY_WORKSPACE_ROOT ?? workspaceRootRaw,
    "workspace root",
  );
  const dir = input.dir ? confinedDir(input.dir, workspaceRoot) : undefined;
  const allowYolo = process.env.AGY_ALLOW_YOLO === "1";

  if (input.yolo && !(allowYolo && input.sandbox === true)) {
    throw new AgyError(
      "yolo requires AGY_ALLOW_YOLO=1 and sandbox: true",
      "YOLO_NOT_APPROVED",
    );
  }

  const tier = input.tier ?? DEFAULT_TIER;
  const model = input.model ?? TIER_MODEL[tier];
  const timeout = normalizeTimeout(input.timeout);

  const args = ["--model", model, "--print-timeout", timeout];
  if (dir) args.push("--add-dir", dir);
  if (input.project) args.push("--project", input.project);
  if (input.yolo) args.push("--dangerously-skip-permissions");
  if (input.sandbox) args.push("--sandbox");
  if (input.continue) args.push("--continue");
  if (input.conversation) args.push("--conversation", input.conversation);
  args.push("-p", input.prompt);

  const start = Date.now();
  const logDir = await mkdtemp(path.join(tmpdir(), "opencode-agy-"));
  let abortHandler: (() => void) | undefined;
  let hostTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  try {
    await chmod(logDir, 0o700);
    const logFile = path.join(logDir, "agy.log");
    args.push("--log-file", logFile);

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(["agy", ...args], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: buildChildEnv(),
        cwd: dir ?? workspaceRoot,
      });
    } catch (err: any) {
      if (err?.code === "ENOENT" || String(err).toLowerCase().includes("not found")) {
        throw new AgyError("agy CLI not found on PATH", "AGY_NOT_FOUND", {
          durationMs: Date.now() - start,
        });
      }
      throw err;
    }

    if (signal) {
      if (signal.aborted) {
        terminateChild(proc);
      } else {
        abortHandler = () => terminateChild(proc);
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    hostTimer = setTimeout(() => {
      timedOut = true;
      terminateChild(proc);
    }, parseDurationMs(timeout) + 1_000);
    hostTimer.unref?.();

    proc.stdin?.end();

    const [out, err, exitCode] = await Promise.all([
      readCapped(proc.stdout as ReadableStream<Uint8Array>, MAX_STDOUT_BYTES),
      readCapped(proc.stderr as ReadableStream<Uint8Array>, MAX_STDERR_CAPTURE_BYTES),
      proc.exited,
    ]);

    const durationMs = Date.now() - start;
    const stdoutText =
      out.dropped > 0 ? `${out.text}\n... [truncated ${out.dropped} bytes]` : out.text;
    const stderrText = truncateText(err.text, MAX_STDERR_BYTES);
    const convId = input.conversation || (await readConvIdFromLog(logFile));
    const convField = convId ? { conversationId: convId } : {};

    if (timedOut) {
      throw new AgyError("agy exceeded its timeout (host timer)", "TIMEOUT", {
        timeout,
        durationMs,
        suggestedNextTimeout: suggestedNextTimeout(durationMs, timeout),
        ...convField,
      });
    }

    if (exitCode !== 0) {
      const classified = classifyError(err.text, exitCode);
      if (classified) {
        throw new AgyError(classified.message, classified.code, {
          ...classified.details,
          timeout,
          durationMs,
          ...(classified.code === "TIMEOUT"
            ? { suggestedNextTimeout: suggestedNextTimeout(durationMs, timeout) }
            : {}),
          ...convField,
        });
      }
      throw new AgyError(`agy exited with code ${exitCode}`, "AGY_FAILED", {
        exitCode,
        stderr: scrubSecrets(stderrText),
        timeout,
        durationMs,
        ...convField,
      });
    }

    if (!stdoutText.trim()) {
      throw new AgyError("agy returned empty output", "EMPTY_OUTPUT", {
        model,
        timeout,
        durationMs,
        ...convField,
      });
    }

    return {
      stdout: scrubSecrets(stdoutText),
      durationMs,
      exitCode,
      model,
      tier,
      conversationId: convId,
    };
  } finally {
    if (hostTimer) clearTimeout(hostTimer);
    if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
    await rm(logDir, { recursive: true, force: true }).catch(() => {});
  }
}

function formatError(err: unknown): {
  content: string;
  metadata: Record<string, unknown>;
} {
  if (err instanceof AgyError) {
    const convId = isValidConversationId(err.details?.conversationId)
      ? err.details.conversationId
      : undefined;
    const resumeHint = convId
      ? `\nTo resume this conversation, pass conversation: "${convId}" (or continue: true) with a higher timeout.`
      : "";
    const content = [
      `AGY_ERROR [${err.code}]`,
      scrubSecrets(err.message),
      err.details ? scrubSecrets(JSON.stringify(err.details, null, 2)) : "",
      resumeHint,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      content,
      metadata: {
        error: true,
        code: err.code,
        details: err.details,
        ...(convId ? { conversationId: convId } : {}),
      },
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  return {
    content: `AGY_UNEXPECTED_ERROR\n${scrubSecrets(msg)}`,
    metadata: { error: true, unexpected: true },
  };
}

const AGY_COMMAND_TEMPLATE = `Delegate this task to the \`agy\` tool (runs Antigravity CLI in headless mode as a sub-agent):

$ARGUMENTS

Guidelines:
- Pick a \`tier\` matching task complexity (default \`${DEFAULT_TIER}\`; \`neon-4-*\`, \`carbon-4-*\`, \`helium-*\`, \`hydrogen-4-*\`, \`claude-sonnet-5-5-*\`, \`claude-opus-5-5-*\`, \`orchestrator-*\`). Or pass an exact display name from \`agy models\` via \`model\`.
- Keep \`dir\` inside the workspace root.
- Use \`sandbox: true\` when terminal access should be restricted. \`yolo: true\` also requires \`AGY_ALLOW_YOLO=1\`.
- Use \`continue: true\` or \`conversation: "<id>"\` to resume after a \`TIMEOUT\`.
- Always inspect and verify \`agy\`'s output/diffs before finishing.`;

const AGY_TOOL_INPUT = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      description: "The task to send to agy. Be specific and scoped.",
    },
    tier: {
      type: "string",
      enum: Object.keys(TIER_MODEL),
      description: `Model tier (default: ${DEFAULT_TIER}).`,
    },
    model: {
      type: "string",
      description:
        "Exact model override from `agy models` (takes precedence over tier).",
    },
    dir: {
      type: "string",
      description:
        "Workspace directory passed to agy (--add-dir). Must resolve inside the workspace root.",
    },
    project: {
      type: "string",
      description: "Project name or ID passed to agy (--project).",
    },
    timeout: {
      oneOf: [{ type: "string" }, { type: "number" }],
      description:
        "Duration string ('15m', '300s', '1h') or positive ms integer. Default '15m', max '4h'.",
    },
    sandbox: {
      type: "boolean",
      description: "Run agy with terminal restrictions (--sandbox).",
    },
    yolo: {
      type: "boolean",
      description:
        "Auto-approve tools inside agy (--dangerously-skip-permissions). Requires sandbox: true and AGY_ALLOW_YOLO=1.",
    },
    continue: {
      type: "boolean",
      description: "Resume the most recent agy conversation (--continue).",
    },
    conversation: {
      type: "string",
      description: "Resume a specific agy conversation by ID (--conversation).",
    },
  },
  required: ["prompt"],
  additionalProperties: false,
} as const;

const AGY_SKILL_ID = "opencode-agy";
const AGY_SKILL_NAME = "opencode-agy";
const AGY_SKILL_PATH = "/builtin/opencode-agy/SKILL.md";
const AGY_SKILL_DESCRIPTION =
  "Driving the `agy` tool to run the Antigravity CLI (Gemini Neon / Carbon / Helium / Hydrogen, Claude 5.5, Orchestrator) as a headless sub-agent. " +
  "Use whenever delegating scoped work to agy, choosing a tier, deciding whether a task is worth delegating, resuming after `AGY_ERROR [TIMEOUT]`, analyzing local files, or handling an `AGY_ERROR [CODE]` result.";

const AGY_SKILL_CONTENT = `# opencode-agy

\`agy\` spawns the Antigravity CLI in headless mode. It is a **cold process**: it sees no chat history, no memory of earlier calls, and only the workspace directory you hand it. Failures return as \`AGY_ERROR [CODE]\` instead of crashing the host.

Nothing \`agy\` produces is verified. Reading, diffing, and testing the result is your job.

## When to delegate

- **Delegate** wide or bulky work: generating tests for a module, scaffolding boilerplate, surveying a directory, summarizing documents, or getting a cross-model second opinion on a design or diff.
- **Do it yourself** when the task is small (< ~20 lines) or depends on context you already hold.
- One focused scope per call. Never run parallel \`agy\` calls editing the same files.

## Writing the brief

- Provide exact workspace-relative or absolute paths inside the project.
- State constraints (language, framework, test runner, what not to touch) and the exact verification command or output format.
- Start prompts with a normal word, not \`/\` (print mode expands leading slash commands).
- Ask for concrete artifacts (diffs, file paths, file:line defects) rather than prose.

## Tiers (default: \`${DEFAULT_TIER}\`)

| Tier | Model | Use for |
| --- | --- | --- |
| \`neon-4-{xhigh,hi,med,lo}\` | Gemini Neon | Default (\`neon-4-hi\`). Frontier reasoning across 4 effort levels. |
| \`carbon-4-{hi,med,lo}\` | Gemini Carbon | Scoped reasoning across 3 effort levels. |
| \`helium-{xhigh,hi,med,lo}\` | Gemini Helium | Fast balanced reasoning across 4 effort levels. |
| \`hydrogen-4-{xhigh,hi,med,lo}\` | Gemini Hydrogen | Fast agentic workhorse for bulk generation / quick sweeps. |
| \`claude-sonnet-5-5-{hi,med,lo}\` | Claude Sonnet 5.5 | Careful multi-file edits and code review. |
| \`claude-opus-5-5-{hi,med,lo}\` | Claude Opus 5.5 | Hardest merges, deep refactors, second opinion on risky diffs. |
| \`orchestrator-{neon,carbon}\` | Orchestrator | Multi-step planning / coordination models. |

Use \`model\` to pass any exact display label from \`agy models\` (overrides \`tier\`).

## Recipes

- **Long tasks & timeouts:** Start heavy merges/refactors with \`timeout: "30m"\`. On \`AGY_ERROR [TIMEOUT]\`, do not restart from scratch — pass \`conversation: details.conversationId\` and \`timeout: details.suggestedNextTimeout\` with a prompt to continue.
- **Local files (PDF/images):** Point \`dir\` to the file's parent directory inside the workspace. Try without \`yolo\` first; \`yolo: true\` requires both \`sandbox: true\` and \`AGY_ALLOW_YOLO=1\`.
- **Sandbox:** \`sandbox: true\` restricts terminal commands only; file reads still work.

## Error handling

- \`TIMEOUT\`: Resume with \`conversation\` + \`details.suggestedNextTimeout\`.
- \`DIR_NOT_ALLOWED\`: Keep \`dir\` inside the workspace root (or omit it for workspace root).
- \`YOLO_NOT_APPROVED\`: Requires \`sandbox: true\` and \`AGY_ALLOW_YOLO=1\`, or omit \`yolo\`.
- \`QUOTA_EXHAUSTED\` / \`AUTH_REQUIRED\` / \`AGY_NOT_FOUND\`: Stop and report to the user; do not retry in a loop.
- \`INVALID_TIER\` / \`MODEL_NOT_FOUND\` / \`INVALID_TIMEOUT\` / \`INVALID_ARGUMENT\`: Fix the argument before retrying.
- \`EMPTY_OUTPUT\` / \`AGY_FAILED\`: Inspect \`details.stderr\`, narrow the brief, and retry once.`;

async function registerAgySkill(ctx: Context): Promise<void> {
  if (typeof ctx.skill?.transform !== "function") return;
  try {
    await ctx.skill.transform((editor) => {
      const existing = editor.get?.(AGY_SKILL_ID);
      if (!existing) {
        editor.add({
          id: AGY_SKILL_ID,
          name: AGY_SKILL_NAME,
          description: AGY_SKILL_DESCRIPTION,
          path: AGY_SKILL_PATH,
          content: AGY_SKILL_CONTENT,
        });
      } else if (
        editor.update &&
        (existing.content !== AGY_SKILL_CONTENT ||
          existing.description !== AGY_SKILL_DESCRIPTION ||
          existing.name !== AGY_SKILL_NAME ||
          existing.path !== AGY_SKILL_PATH)
      ) {
        editor.update(AGY_SKILL_ID, (s) => {
          s.name = AGY_SKILL_NAME;
          s.description = AGY_SKILL_DESCRIPTION;
          s.path = AGY_SKILL_PATH;
          s.content = AGY_SKILL_CONTENT;
        });
      }
    });
  } catch (err) {
    console.warn(
      "[agy] skill registration skipped:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

export default {
  id: "agy",
  setup: async (ctx: Context) => {
    const defaultWorkspace =
      ctx.location?.directory ?? ctx.directory ?? process.cwd();

    if (typeof ctx.tool?.transform === "function") {
      await ctx.tool.transform((editor) => {
        editor.add({
          name: "agy",
          description:
            "Delegate a well-scoped task to the Antigravity CLI (agy) in headless mode. " +
            "Best for bulk work, scaffolding, tests, research, or cross-model verification. " +
            "Always verify the result. Supports conversation resume (`continue` / `conversation`) and `--sandbox`.",
          input: AGY_TOOL_INPUT,
          options: { codemode: false },
          execute: async (input, context) => {
            try {
              const root = context?.directory ?? context?.cwd ?? defaultWorkspace;
              const result = await runAgy(input, root, context?.signal);
              const header = [
                "## agy result",
                `model: ${result.model}`,
                `duration: ${result.durationMs}ms`,
                result.conversationId ? `conversation: ${result.conversationId}` : "",
                input.sandbox ? "sandbox: true" : "",
                input.continue || input.conversation ? "resumed: true" : "",
              ]
                .filter(Boolean)
                .join("\n");

              return {
                content: `${header}\n\n${result.stdout}`,
                metadata: {
                  model: result.model,
                  tier: result.tier,
                  durationMs: result.durationMs,
                  exitCode: result.exitCode,
                  ...(result.conversationId
                    ? { conversationId: result.conversationId }
                    : {}),
                },
              };
            } catch (err) {
              return formatError(err);
            }
          },
        });
      });
    }

    if (typeof ctx.command?.transform === "function") {
      await ctx.command.transform((editor) => {
        editor.add({
          name: "agy",
          description: "Delegate a task to agy (Antigravity CLI sub-agent)",
          execute: async (input) => {
            if (typeof ctx.session?.prompt !== "function") {
              throw new Error(
                "agy plugin: ctx.session.prompt is unavailable; cannot execute /agy",
              );
            }
            const argText = input.prompt?.text ?? "";
            const text = AGY_COMMAND_TEMPLATE.replace("$ARGUMENTS", () => argText);
            await ctx.session.prompt({
              ...input.prompt,
              sessionID: input.sessionID,
              text,
              delivery: input.delivery,
            });
          },
        });
      });
    }

    await registerAgySkill(ctx);
  },
};
