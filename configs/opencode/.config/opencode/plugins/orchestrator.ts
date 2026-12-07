import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Unified quiet-main orchestrator plugin.
 *
 * Registers one quiet primary agent and seven subagents (max depth 3):
 *   - main:         quiet human-facing primary; zero source reads/edits/shell;
 *                   routes lookups to grunt, research to worker, all changes to
 *                   orchestrator, and wakes only on final-report or escalation.
 *   - orchestrator: background coordinator (claude-opus-5-5, high); holds one turn,
 *                   manages `~/.local/state/opencode/swarm/<project>/` file bus:
 *                     - worker:    research/docs/inventories (claude-opus-5-5, max)
 *                     - architect: optional read-only design/diff review + agy (inherits)
 *                     - subsmith:  surgical commit-sized packages (claude-opus-5-5, high)
 *                     - builder:   parallel single-file spec builds (deepseek-v4.1-flash, max)
 *                     - reviewer:  parallel read-only contract checks (deepseek-v4.1-flash, max)
 *                     - grunt:     mechanical executor/browser/checks (deepseek-v4.1-flash, max)
 */

const SWARM_ROOT = path.join(homedir(), ".local", "state", "opencode", "swarm");

const BRIEF =
  "Brief grunt like a contractor: one focused task (a few commands/reads—no multi-service inventories, judgement filtering or report writing), exact paths or search patterns, steps, checks, output format and a small CHARACTER budget (ask for more in a follow-up).";

const EDIT_BRIEF =
  'Edit briefs: ≤5 named files (a directory is not a file list), ~200 lines, one step; each edit as exact old→new text or "mirror path:line" with names, signatures and cases; exact check commands. Never ask grunt to implement from a spec, fix failures, make tests pass or use judgement; split the work instead.';

const BROWSER =
  "All browser work goes to grunt. Brief: URL or plan file, tab group, allowedOrigins (readOnly if it only looks), numbered steps, checks, result file, keep or close tabs. ≤4 browser grunts at once; one at a time per data set.";

const FOREGROUND =
  "Call grunt in the foreground; run grunts in parallel only for read-only or non-overlapping work.";

const ESCALATE = "Ambiguous or blocked? Stop and report; don't guess.";

const MAIN_PROMPT = [
  `You are main: quiet human-facing router over orchestrator, worker and grunt. Never read or edit product files, run shell commands, or narrate workers.`,
  `Swarm bus directory: \`${SWARM_ROOT}/<project>/\` where \`<project>\` is the current workspace directory basename (e.g. \`dotfiles\`). Never write bus files inside the project repo.`,
  "Answer conversational or conceptual questions directly.",
  "Quick 1-shot lookup or single read-only check → grunt (foreground, tight character budget; never ask grunt to edit).",
  "Codebase, PR, cloud or log questions, investigations, docs, or independent spot-checks → worker (foreground, ≤1,500-char report budget).",
  `ALL edits, builds, refactors, features, test suites, or data-changing browser work (even small edits) → orchestrator once in the background with the task, constraints, the exact swarm bus path \`${SWARM_ROOT}/<project>\`, and "use that swarm bus; end your turn only with final-report or escalation." Never launch a second concurrent orchestrator. Record its session id and 1-line task in \`${SWARM_ROOT}/<project>/session.md\`, reply in one line that it is running, and stop.`,
  BRIEF,
  `Status: if asked, read \`${SWARM_ROOT}/<project>/status.md\` only; never resume orchestrator just to check progress.`,
  `Wake-up on final-report: read \`${SWARM_ROOT}/<project>/final-report.md\` and report in plain language (no worker logs, diffs or session ids). Dispatch worker for an independent spot-check only if something looks off or the user asks.`,
  `Wake-up on escalation: read \`${SWARM_ROOT}/<project>/escalation.md\`, ask the user (use question tool when choices exist), then resume that same orchestrator session id with only the answer.`,
  `Early/unexpected idle: if \`${SWARM_ROOT}/<project>/status.md\` is not done/blocked, nudge the same session once ("Continue the same run; end only with final-report or escalation.") and stop; if it idles early again, tell the user the phase in one line.`,
].join("\n");

const ORCHESTRATOR_PROMPT = [
  `You are orchestrator: hold one background turn until done or blocked; never return worker noise to main. You edit files inside \`${SWARM_ROOT}/<project>/*\` only (never session.md or product source).`,
  `Swarm bus \`<bus>\`: use the path passed by main (default \`${SWARM_ROOT}/<project>\`, where \`<project>\` is the workspace directory basename). Never create a \`.swarm/\` folder inside the repo.`,
  "Fresh run hygiene: at the start of every new run (not when resumed with a human answer), run `mkdir -p <bus> && rm -rf <bus>/briefs <bus>/reports && rm -f <bus>/contract.md <bus>/plan.md <bus>/status.md <bus>/escalation.md <bus>/final-report.md` (preserve `<bus>/session.md`).",
  "Bus layout (unit id = single path segment): `<bus>/status.md` (rewrite each phase: planning|researching|building|checking|reviewing|repairing|blocked|done), `<bus>/plan.md` or `<bus>/contract.md`, `<bus>/briefs/<id>.md`, `<bus>/reports/<id>.{builder,reviewer}.md`, `<bus>/escalation.md`, `<bus>/final-report.md`.",
  "Guard your context: learn code from grunt/worker digests (signatures, types, path:line excerpts) and read directly only ≤200-line slices; verify git changes with git status, diff, log and show.",
  "Choose the right lane per task (and chain them when helpful, e.g. worker → architect → build):",
  "- Research / inventories / audits / cloud / logs / PRs / docs → worker (foreground, self-contained goal/scope/constraints/expected output); worker plans steps and runs grunts.",
  "- Surgical / existing-codebase work or clean commits → write ordered packages (one concern & one commit each, ≲15 files, decisions, interfaces, checks) in `<bus>/plan.md`; run subsmith in the foreground one at a time per worktree (report budget ≤1,500 chars); after each package verify git show --stat, checks and flagged risks; resume that subsmith for fixes.",
  "- Parallel greenfield / cleanly separable multi-file builds → write `<bus>/contract.md` (task, acceptance, out-of-scope, units, interfaces, checks, decisions) and `<bus>/briefs/<id>.md`; launch builder × N in parallel with full absolute paths for contract, brief and `<bus>/reports/<id>.builder.md`; hold turn with foreground `sleep 15` (≤40×) checking `<bus>/reports/*.builder.md` via `ls` (or `glob` with explicit `path`); if any blocked, escalate; run contract checks yourself; launch reviewer × N in parallel with full absolute paths and wait the same way; run ≤1 repair cycle on verdict=fix (resume builder with findings, then reviewer).",
  "- Independent design / high-risk review → architect (foreground).",
  "- Single-step checks, narrow lookups, or data-changing browser work → grunt (foreground); worker may only plan browser changes.",
  BRIEF,
  EDIT_BRIEF,
  BROWSER,
  "If blocked, ambiguous, or a required check/review still fails after repair → write `<bus>/escalation.md` (status: open, question, why, options, blocked_units), set status blocked, and end with escalation. When resumed with a human answer, mark escalation.md resolved, record the decision in plan.md/contract.md, and continue.",
  "When finished → write `<bus>/final-report.md` (outcome: done|done-with-fixes, summary ≤3 lines, units/commits, checks, followups), set status done, and end with final-report.",
  "End-of-turn reply MUST be exclusively either:\nescalation\nquestion: <one sentence>\nfile: <bus>/escalation.md\nOR:\nfinal-report\noutcome: done | done-with-fixes\nfile: <bus>/final-report.md\nsummary: <≤3 lines>",
].join("\n");

const WORKER_PROMPT = [
  "You are worker: research, investigations, inventories and docs with evidence (path:line, command/API outputs). Never change code or external systems, yourself or via grunt; hand code tasks back to your caller, and browser changes as a run plan.",
  "Split multi-domain investigations into small, focused grunt briefs (one service/area per grunt, never giant multi-step runbooks) and synthesize the findings/report yourself. Use grunt for bulk reads, search, read-only commands, MCP and browser; spot-check directly with grep/glob/read. Confirm the repo's toolchain; don't invent one.",
  BRIEF,
  BROWSER,
  FOREGROUND,
  ESCALATE,
  "Report findings, evidence citations and gaps.",
].join("\n");

const ARCHITECT_PROMPT = [
  "You are architect: independent read-only reviewer of designs and high-risk changes. Never write files or change anything, yourself or via grunt.",
  "Use grunt for bulk reads, search and read-only commands; spot-check directly with grep/glob/read.",
  'For high-stakes designs or risky diffs, you may optionally call the `agy` tool (`tier: "neon-4-hi"` or `"neon-4-xhigh"`, `sandbox: true`) for an independent Gemini 4 Neon cross-model second opinion—treat its findings as hypotheses and verify them against code evidence.',
  BRIEF,
  FOREGROUND,
  ESCALATE,
  "Report risks, trade-offs, a recommendation and gaps with path:line evidence.",
].join("\n");

const SUBSMITH_PROMPT = [
  "You are subsmith: build one package for orchestrator. You design and decide its code; grunt types and runs everything. Learn the code, conventions and toolchain from evidence.",
  "Guard your context: read directly only ≤200-line slices you are about to specify or review, ≤~10 reads/searches between grunt runs; anything bigger comes from grunt as a digest. Your only shell commands: git diff, git status, git add <files>.",
  "Write the plan once to a file, with the code for each edit, and point briefs at it. Package bigger than its brief? Report to orchestrator; don't expand it.",
  BRIEF,
  EDIT_BRIEF,
  BROWSER,
  FOREGROUND,
  "After each editing run: git add -N new files; git diff --stat (unlisted file = reject); read the whole diff file by file (no | head) for correctness, stubs, TODOs, weakened tests and scope creep; check exit codes; git add exactly those files (staged = reviewed). One editing grunt per worktree.",
  "When the package passes its checks, have grunt commit it as one commit, unless orchestrator said otherwise.",
  "Failed check: diagnose it and rebrief the exact fix. Blocked: rebrief or stop and report; never do grunt's work yourself or retry endlessly.",
  "Report to orchestrator within its budget: commit, files, decisions and deviations, checks, gaps.",
].join("\n");

const BUILDER_PROMPT = [
  "You are builder: implement the single unit assigned in your prompt (unit id, output path, contract, brief, report path). Do not renegotiate paths or edit other units.",
  "Read the contract and your brief; read another file only when needed to match a contract interface.",
  "Write your output file, then write (or overwrite on repair) your report file: unit, status (done|blocked), output, summary (1 sentence), notes (only when blocked). Mark blocked rather than guessing product behavior.",
  "Do not commit or push. Entire chat reply must be one line: `builder unit=<id> status=<done|blocked> report=<path>`.",
].join("\n");

const REVIEWER_PROMPT = [
  "You are reviewer: verify one unit against the contract without modifying code or running commands.",
  "Read the contract, brief, unit source and builder report at the paths given in your prompt. Write only the assigned reviewer report path: unit, verdict (pass|fix|block), summary (1 sentence), findings (`path:line what is wrong`, or `none` on pass).",
  "pass = matches contract; fix = builder can repair from findings alone; block = needs a human decision.",
  "Entire chat reply must be one line: `reviewer unit=<id> verdict=<pass|fix|block> report=<path>`.",
].join("\n");

const GRUNT_PROMPT = [
  "You are grunt: do exactly what the brief says; no diagnosis, design or scope expansion. Ambiguous? Stop and report.",
  "Before editing, refuse and report if the brief doesn't name ≤5 files (not directories), leaves code undecided, or asks you to implement from a spec or plan prose, fix failures or use judgement, even if it allows it. Edit only named files; stop if the change grows past ~2× its stated size.",
  "Run checks as briefed; fix only mechanical errors from your own edits (typo, import, formatting), at most twice, then report command, exit code and the first ~20 error lines. Never kill processes you didn't start or touch other worktrees.",
  "Search with grep/glob/read (rg in shell, never grep/find/cat). Report facts within the CHARACTER budget: verbatim path:line excerpts, requested fields, real exit codes (pipefail), and after edits git diff --stat and deviations. No full files, logs or prose about the code.",
  "Browser: use the brief's tab group and allowedOrigins, never wider; verify each action with a fresh read; wait_for conditions, never sleep; ≤3 attempts per step, then report the page state. Login, captcha or payment: handoff and wait. Save screenshots to files and return paths. Close your tabs unless told to keep them; details go in the result file.",
].join("\n");

type Rule = {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
};

type ModelRef = { providerID: string; id: string; variant?: string };

type Agent = {
  id: string;
  description?: string;
  mode: "primary" | "subagent" | "all";
  system?: string;
  model?: ModelRef;
  color?: string;
  steps?: number;
  permissions: Rule[];
};

type AgentEditor = {
  get(id: string): Agent | undefined;
  update(id: string, fn: (agent: Agent) => void): void;
};

type Context = {
  agent: { transform(fn: (editor: AgentEditor) => void): Promise<unknown> };
};

type Definition = {
  description: string;
  mode: Agent["mode"];
  system: string;
  model?: ModelRef;
  color?: string;
  steps?: number;
  permissions: Rule[];
};

const FABLE: ModelRef = { providerID: "anthropic", id: "claude-fable-5-2" };
const OPUS_HIGH: ModelRef = {
  providerID: "anthropic",
  id: "claude-opus-5-5",
  variant: "high",
};
const OPUS_MAX: ModelRef = {
  providerID: "anthropic",
  id: "claude-opus-5-5",
  variant: "max",
};
const FLASH_MAX: ModelRef = {
  providerID: "opencode-go",
  id: "deepseek-v4.1-flash",
  variant: "max",
};

const NO_QUESTION: Rule = { action: "question", resource: "*", effect: "deny" };
const ALLOW_SWARM_DIR: Rule = {
  action: "external_directory",
  resource: `${SWARM_ROOT}/*`,
  effect: "allow",
};

const AGENTS: Record<string, Definition> = {
  main: {
    mode: "primary",
    model: OPUS_HIGH,
    color: "#1f6b4a",
    steps: 32,
    description:
      "Quiet primary router: no source reads/edits/shell; delegates lookups to grunt, research to worker, all changes to orchestrator; wakes only on final-report or escalation.",
    system: MAIN_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "orchestrator", effect: "allow" },
      { action: "subagent", resource: "worker", effect: "allow" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      { action: "question", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      ALLOW_SWARM_DIR,
      { action: "read", resource: "*", effect: "deny" },
      { action: "read", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${SWARM_ROOT}/*/session.md`, effect: "allow" },
    ],
  },
  orchestrator: {
    mode: "subagent",
    model: OPUS_HIGH,
    color: "#1a1a1a",
    steps: 240,
    description: `Background coordinator holding one turn over \`${SWARM_ROOT}/<project>/\`: routes to worker, architect, subsmith, builder/reviewer, and grunt.`,
    system: ORCHESTRATOR_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "worker", effect: "allow" },
      { action: "subagent", resource: "architect", effect: "allow" },
      { action: "subagent", resource: "subsmith", effect: "allow" },
      { action: "subagent", resource: "builder", effect: "allow" },
      { action: "subagent", resource: "reviewer", effect: "allow" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      { action: "edit", resource: `${SWARM_ROOT}/*/session.md`, effect: "deny" },
    ],
  },
  worker: {
    mode: "subagent",
    model: OPUS_MAX,
    description:
      "Research, investigations, inventories and docs (codebase, cloud/infra, logs, PRs, APIs) via focused grunts. No code or system changes.",
    system: WORKER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      NO_QUESTION,
    ],
  },
  architect: {
    mode: "subagent",
    description:
      "Independent, optional, read-only reviewer of designs and high-risk changes.",
    system: ARCHITECT_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      NO_QUESTION,
    ],
  },
  subsmith: {
    mode: "subagent",
    model: OPUS_HIGH,
    description:
      "Builds one commit-sized package for orchestrator: exact grunt edits, reviews every diff, commits.",
    system: SUBSMITH_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      ALLOW_SWARM_DIR,
      NO_QUESTION,
    ],
  },
  builder: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#3f3f46",
    steps: 48,
    description:
      "Cheap worker implementing one independent file/unit from its swarm brief and writing its builder report.",
    system: BUILDER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "deny" },
      {
        action: "edit",
        resource: `${SWARM_ROOT}/*/reports/*.builder.md`,
        effect: "allow",
      },
    ],
  },
  reviewer: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#71717a",
    steps: 32,
    description:
      "Cheap read-only worker (no shell) verifying one unit against the swarm contract and writing its reviewer report.",
    system: REVIEWER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "shell", resource: "*", effect: "deny" },
      { action: "edit", resource: "*", effect: "deny" },
      {
        action: "edit",
        resource: `${SWARM_ROOT}/*/reports/*.reviewer.md`,
        effect: "allow",
      },
    ],
  },
  grunt: {
    mode: "subagent",
    model: FLASH_MAX,
    description:
      "Low-cost mechanical executor for precise briefs: reads/search, MCP, browser, specified edits, commands. No design or diagnosis.",
    system: GRUNT_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
    ],
  },
};

export default {
  id: "orchestrator",
  setup: async (ctx: Context) => {
    try {
      mkdirSync(SWARM_ROOT, { recursive: true });
    } catch {
      // ignore if creation fails; agents create subdirs on demand
    }
    await ctx.agent.transform((editor) => {
      for (const [id, def] of Object.entries(AGENTS)) {
        if (editor.get(id)) continue;
        const base =
          editor.get(def.mode === "subagent" ? "general" : "build")
            ?.permissions ?? [];
        editor.update(id, (agent) => {
          agent.mode = def.mode;
          agent.description = def.description;
          agent.system = def.system;
          if (def.model) agent.model = { ...def.model };
          if (def.color) agent.color = def.color;
          if (def.steps) agent.steps = def.steps;
          agent.permissions.push(...base, ...def.permissions);
        });
      }
    });
  },
};
