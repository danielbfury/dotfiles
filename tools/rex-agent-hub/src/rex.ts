import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findGitBin, findRexBin, shortenHome } from "./paths.ts";
import type { AgentRow, AgentState, GitStatus, RemoteHostState } from "./types.ts";

const execFileAsync = promisify(execFile);

const TERMINAL_CREATOR = "com.superlogical.terminal";
const IGNORED_BLOCK_LABELS = new Set([
  "agents",
  "agents-orbit",
  "agents-waiting",
  "agent-switcher",
  "agent-sidebar",
]);

const KNOWN_EXECUTABLES: Record<string, string> = {
  antigravity: "antigravity",
  agy: "antigravity",
  opencode: "opencode",
  claude: "claude-code",
  codex: "codex",
  pi: "pi",
};

const VALID_STATES = new Set<AgentState>(["blocked", "error", "done", "working", "idle"]);

export const STATE_ORDER: Record<AgentState, number> = {
  blocked: 0,
  error: 1,
  done: 2,
  working: 3,
  idle: 4,
};

const GIT_TTL_MS = 5000;
const gitCache = new Map<string, { at: number; value: GitStatus | null }>();

async function runExec(
  bin: string,
  args: string[],
  timeoutMs = 5000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const rec = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : null;
    return {
      ok: false,
      stdout: rec && typeof rec.stdout === "string" ? rec.stdout : "",
      stderr:
        rec && typeof rec.stderr === "string"
          ? rec.stderr
          : rec && typeof rec.message === "string"
            ? rec.message
            : "exec failed",
    };
  }
}

export async function rexJson<T>(args: string[], timeoutMs = 5000): Promise<T | null> {
  const res = await runExec(findRexBin(), args, timeoutMs);
  if (!res.ok || !res.stdout.trim()) return null;
  try {
    return JSON.parse(res.stdout) as T;
  } catch {
    return null;
  }
}

interface ProcEntry {
  name?: string;
  argv0?: string;
  invoked_path?: string;
  path?: string;
  cwd?: string;
}

interface ProcessResult {
  foreground?: ProcEntry;
  ancestors?: ProcEntry[];
}

interface ProgramStatusRecord {
  id?: string | null;
  state?: string;
  app?: string;
  effective_app?: string;
  kind?: string;
  msg?: string;
  updated_at?: string;
}

interface ProgramStatusResult {
  records?: ProgramStatusRecord[];
}

interface TitleResult {
  title?: string;
}

interface SessionListResult {
  sessions?: Array<{ session_id: string; label?: string }>;
}

interface LayoutNode {
  rect?: [number, number, number, number];
  block_id?: string;
  split?: {
    direction?: string;
    before?: LayoutNode;
    after?: LayoutNode;
  };
}

interface SessionInspectResult {
  session_id: string;
  label?: string;
  active_window_id?: string;
  windows?: Array<{
    window_id: string;
    label?: string;
    focused_block_id?: string;
    layers?: Array<{
      layout?: LayoutNode;
      blocks?: Array<{
        block_id: string;
        label?: string;
        creator_name?: string;
      }>;
    }>;
  }>;
}

export interface BlockRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function extractBlockRects(node: LayoutNode | undefined, out: Map<string, BlockRect>): void {
  if (!node) return;
  if (node.block_id && Array.isArray(node.rect) && node.rect.length >= 4) {
    out.set(node.block_id, {
      x: node.rect[0],
      y: node.rect[1],
      w: node.rect[2],
      h: node.rect[3],
    });
  }
  if (node.split) {
    extractBlockRects(node.split.before, out);
    extractBlockRects(node.split.after, out);
  }
}

export function computePanePositions(
  items: Array<{ block_id: string; rect?: BlockRect }>,
): Map<string, string> {
  const result = new Map<string, string>();
  if (items.length <= 1) {
    for (const item of items) result.set(item.block_id, "");
    return result;
  }

  const sorted = [...items].sort((a, b) => {
    const ay = a.rect?.y ?? 0;
    const by = b.rect?.y ?? 0;
    const ax = a.rect?.x ?? 0;
    const bx = b.rect?.x ?? 0;
    if (Math.abs(ay - by) > 0.02) return ay - by;
    if (Math.abs(ax - bx) > 0.02) return ax - bx;
    return a.block_id.localeCompare(b.block_id);
  });

  if (sorted.length === 2) {
    const a = sorted[0].rect;
    const b = sorted[1].rect;
    if (a && b) {
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      if (dx >= dy) {
        const left = a.x <= b.x ? sorted[0] : sorted[1];
        const right = left === sorted[0] ? sorted[1] : sorted[0];
        result.set(left.block_id, "left");
        result.set(right.block_id, "right");
        return result;
      }
      const top = a.y <= b.y ? sorted[0] : sorted[1];
      const bottom = top === sorted[0] ? sorted[1] : sorted[0];
      result.set(top.block_id, "top");
      result.set(bottom.block_id, "bottom");
      return result;
    }
  }

  for (let i = 0; i < sorted.length; i++) {
    result.set(sorted[i].block_id, `#${i + 1}`);
  }
  return result;
}

interface HostsListResult {
  hosts?: Array<{ host?: { label?: string } }>;
}

interface ClientListResult {
  clients?: Array<{
    client_id: string;
    connection_state?: string;
    info?: { kind?: string; name?: string; label?: string };
    session_ids?: string[];
  }>;
}

function basenameOf(raw: string | undefined): string {
  if (!raw) return "";
  const cleaned = raw.replace(/^-/, "");
  const parts = cleaned.split("/");
  return (parts[parts.length - 1] || "").toLowerCase();
}

export function normalizeAppName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase().trim();
  if (!lower) return null;
  if (lower === "agy" || lower.includes("antigravity")) return "antigravity";
  if (lower === "claude" || lower === "claude-code" || lower === "claude code") return "claude-code";
  if (lower === "opencode" || lower === "opencode-v2") return "opencode";
  if (lower === "codex" || lower === "openai-codex") return "codex";
  if (lower === "pi") return "pi";
  return lower;
}

function detectAppFromProc(proc: ProcessResult | null): string | null {
  if (!proc) return null;
  const entries: ProcEntry[] = [];
  if (proc.foreground) entries.push(proc.foreground);
  if (Array.isArray(proc.ancestors)) entries.push(...proc.ancestors);

  for (const entry of entries) {
    for (const field of [entry.argv0, entry.name, entry.invoked_path, entry.path]) {
      const base = basenameOf(field);
      if (base && KNOWN_EXECUTABLES[base]) {
        return KNOWN_EXECUTABLES[base];
      }
    }
  }
  return null;
}

function inferTitleState(app: string, title: string): AgentState {
  if (app === "claude-code") {
    const trimmed = title.trim();
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx > 0) {
      const head = trimmed.slice(0, spaceIdx);
      if (head && !/[a-zA-Z0-9.,!?;:'"()[\]{}]/.test(head)) {
        return head === "✳" ? "idle" : "working";
      }
    }
  }
  return "idle";
}

export function resolveDisplayName(
  title: string,
  app: string,
  sessionLabel: string,
  windowLabel: string,
  cwd = "",
): { name: string; isCustom: boolean } {
  let clean = (title || "").trim();
  if (clean.startsWith("OC | ")) {
    clean = clean.slice(5).trim();
  }
  const spaceIdx = clean.indexOf(" ");
  if (spaceIdx > 0) {
    const head = clean.slice(0, spaceIdx);
    const rest = clean.slice(spaceIdx + 1).trim();
    if (rest && head && !/[a-zA-Z0-9]/.test(head)) {
      clean = rest;
    }
  }
  const generic = new Set([app, "claude", "claude-code", "codex", "opencode", "pi", "antigravity", "agy"]);
  if (!clean || generic.has(clean.toLowerCase().replace(/\s+/g, "-"))) {
    if (windowLabel && !windowLabel.startsWith("Window ")) {
      return { name: windowLabel, isCustom: false };
    }
    const folder = basenameOf(cwd.replace(/\/+$/, ""));
    if (sessionLabel && sessionLabel !== "Onboarding") {
      return { name: sessionLabel, isCustom: false };
    }
    if (folder) {
      return { name: folder, isCustom: false };
    }
    return { name: sessionLabel || app, isCustom: false };
  }
  return { name: clean, isCustom: true };
}

export function cleanDisplayName(
  title: string,
  app: string,
  sessionLabel: string,
  windowLabel: string,
  cwd = "",
): string {
  return resolveDisplayName(title, app, sessionLabel, windowLabel, cwd).name;
}

export async function getGitStatus(cwd: string): Promise<GitStatus | null> {
  if (!cwd) return null;
  const now = Date.now();
  const cached = gitCache.get(cwd);
  if (cached && now - cached.at < GIT_TTL_MS) {
    return cached.value;
  }
  const res = await runExec(
    findGitBin(),
    ["-C", cwd, "status", "--porcelain=v2", "--branch"],
    2000,
  );
  let value: GitStatus | null = null;
  if (res.ok) {
    const info: GitStatus = { branch: "?", ahead: 0, behind: 0, changed: 0 };
    for (const line of res.stdout.split("\n")) {
      if (!line) continue;
      if (line.startsWith("# branch.head ")) {
        info.branch = line.slice("# branch.head ".length).trim();
      } else if (line.startsWith("# branch.ab ")) {
        const parts = line.slice("# branch.ab ".length).trim().split(/\s+/);
        if (parts.length >= 2) {
          info.ahead = Math.abs(parseInt(parts[0], 10) || 0);
          info.behind = Math.abs(parseInt(parts[1], 10) || 0);
        }
      } else if (!line.startsWith("#")) {
        info.changed += 1;
      }
    }
    value = info;
  }
  gitCache.set(cwd, { at: now, value });
  return value;
}

async function scanServer(serverLabel: string | null): Promise<AgentRow[]> {
  const serverArgs = serverLabel ? ["-S", serverLabel] : [];
  const list = await rexJson<SessionListResult>([...serverArgs, "ls", "--json"]);
  if (!list?.sessions?.length) return [];

  const rows: AgentRow[] = [];

  await Promise.all(
    list.sessions.map(async (session) => {
      const view = await rexJson<SessionInspectResult>([
        ...serverArgs,
        "session",
        "inspect",
        session.session_id,
        "--json",
      ]);
      if (!view?.windows?.length) return;

      const blockTasks: Array<Promise<void>> = [];

      for (let winIdx = 0; winIdx < view.windows.length; winIdx++) {
        const win = view.windows[winIdx];
        const windowIndex = winIdx + 1;
        const isActiveWin = view.active_window_id === win.window_id;
        const winRects = new Map<string, BlockRect>();
        for (const layer of win.layers ?? []) {
          extractBlockRects(layer.layout, winRects);
        }
        const winRows: AgentRow[] = [];
        const winTasks: Array<Promise<void>> = [];

        for (const layer of win.layers ?? []) {
          for (const block of layer.blocks ?? []) {
            if (block.creator_name !== TERMINAL_CREATOR) continue;
            if (block.label && IGNORED_BLOCK_LABELS.has(block.label)) continue;

            winTasks.push(
              (async () => {
                const [status, proc] = await Promise.all([
                  rexJson<ProgramStatusResult>([
                    ...serverArgs,
                    "block",
                    "call",
                    "-s",
                    session.session_id,
                    "-b",
                    block.block_id,
                    "program_status",
                  ]),
                  rexJson<ProcessResult>([
                    ...serverArgs,
                    "block",
                    "call",
                    "-s",
                    session.session_id,
                    "-b",
                    block.block_id,
                    "process",
                  ]),
                ]);

                let root: ProgramStatusRecord | undefined;
                for (const r of status?.records ?? []) {
                  if (r.id == null || r.id === "") root = r;
                }

                const app =
                  normalizeAppName(root?.effective_app ?? root?.app) ?? detectAppFromProc(proc);
                if (!app) return;

                const titleRes = await rexJson<TitleResult>([
                  ...serverArgs,
                  "block",
                  "call",
                  "-s",
                  session.session_id,
                  "-b",
                  block.block_id,
                  "title",
                ]);

                const title = titleRes?.title ?? "";
                const rawState = root?.state as AgentState | undefined;
                const state: AgentState =
                  rawState && VALID_STATES.has(rawState)
                    ? rawState
                    : inferTitleState(app, title);

                const rawCwd = proc?.foreground?.cwd ?? "";
                const git = serverLabel ? null : await getGitStatus(rawCwd);
                const sessionLabel = view.label || session.label || session.session_id;
                const windowLabel = win.label || "";
                const resolved = resolveDisplayName(title, app, sessionLabel, windowLabel, rawCwd);

                winRows.push({
                  server: serverLabel,
                  session_id: session.session_id,
                  window_id: win.window_id,
                  window_index: windowIndex,
                  block_id: block.block_id,
                  session: sessionLabel,
                  window_label: windowLabel,
                  title,
                  display_name: resolved.name,
                  has_custom_title: resolved.isCustom,
                  pane_position: "",
                  app,
                  state,
                  kind: root?.kind ?? "",
                  msg: root?.msg ?? "",
                  cwd: serverLabel ? rawCwd : shortenHome(rawCwd),
                  updated: root?.updated_at ?? "",
                  focused: isActiveWin && win.focused_block_id === block.block_id,
                  git,
                });
              })(),
            );
          }
        }

        blockTasks.push(
          Promise.all(winTasks).then(() => {
            const positions = computePanePositions(
              winRows.map((r) => ({ block_id: r.block_id, rect: winRects.get(r.block_id) })),
            );
            for (const r of winRows) {
              r.pane_position = positions.get(r.block_id) ?? "";
              rows.push(r);
            }
          }),
        );
      }

      await Promise.all(blockTasks);
    }),
  );

  return rows;
}

export async function scanAllAgents(): Promise<{
  agents: AgentRow[];
  hosts: RemoteHostState[];
}> {
  const localAgents = await scanServer(null);
  const hostsList = await rexJson<HostsListResult>(["hosts", "list", "--json"]);
  const hosts: RemoteHostState[] = [];
  const remoteAgents: AgentRow[] = [];

  for (const item of hostsList?.hosts ?? []) {
    const label = item.host?.label;
    if (!label) continue;
    try {
      const agents = await scanServer(label);
      remoteAgents.push(...agents);
      hosts.push({ label, reachable: true });
    } catch (err) {
      hosts.push({
        label,
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const all = [...localAgents, ...remoteAgents];
  all.sort((a, b) => {
    const oa = STATE_ORDER[a.state] ?? 9;
    const ob = STATE_ORDER[b.state] ?? 9;
    if (oa !== ob) return oa - ob;
    if (a.display_name !== b.display_name) return a.display_name.localeCompare(b.display_name);
    return b.updated.localeCompare(a.updated);
  });

  return { agents: all, hosts };
}

export interface JumpResult {
  ok: boolean;
  warning?: string;
}

export async function jumpToAgent(agent: AgentRow, raiseApp = false): Promise<JumpResult> {
  const rexBin = findRexBin();
  const serverArgs = agent.server ? ["-S", agent.server] : [];

  const clientsRes = await runExec(rexBin, ["client", "ls", "--json"], 4000);
  const appClientIds: string[] = [];
  if (clientsRes.ok && clientsRes.stdout.trim()) {
    try {
      const parsed: unknown = JSON.parse(clientsRes.stdout);
      if (typeof parsed === "object" && parsed !== null) {
        const rawClients = (parsed as Record<string, unknown>).clients;
        if (Array.isArray(rawClients)) {
          for (const item of rawClients) {
            if (typeof item !== "object" || item === null) continue;
            const c = item as Record<string, unknown>;
            const info =
              typeof c.info === "object" && c.info !== null
                ? (c.info as Record<string, unknown>)
                : null;
            const kind = info && typeof info.kind === "string" ? info.kind : "";
            const conn = typeof c.connection_state === "string" ? c.connection_state : "connected";
            const id = typeof c.client_id === "string" ? c.client_id : "";
            if (id && kind === "app" && conn === "connected") {
              appClientIds.push(id);
            }
          }
        }
      }
    } catch {
      // ignore parse failure
    }
  }

  const focusTasks: Array<Promise<{ ok: boolean; stdout: string; stderr: string }>> = [];

  if (agent.window_id) {
    focusTasks.push(
      runExec(rexBin, [...serverArgs, "window", "focus", "-s", agent.session_id, agent.window_id], 4000),
    );
  }
  if (agent.block_id) {
    focusTasks.push(
      runExec(rexBin, [...serverArgs, "focus", "-s", agent.session_id, agent.block_id], 4000),
    );
  }

  const selectArgs = [`session_id=${agent.session_id}`];
  if (agent.window_id) {
    selectArgs.push(`window_id=${agent.window_id}`);
  }

  const selectTasks = appClientIds.map((clientId) =>
    runExec(rexBin, ["-C", clientId, "do", "session.select", ...selectArgs], 4000),
  );

  const [, selectResults] = await Promise.all([
    Promise.all(focusTasks),
    Promise.all(selectTasks),
  ]);

  let warning: string | undefined;
  for (const res of selectResults) {
    if (!res.ok && res.stderr.toLowerCase().includes("remote control")) {
      warning = "Enable Remote Control in Rex Settings → General";
      break;
    }
  }

  if (raiseApp && process.platform === "darwin") {
    await runExec("/usr/bin/open", ["-a", "Rex"], 2000);
  }

  return { ok: !warning, warning };
}
