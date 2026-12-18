import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Unified quiet-main orchestrator plugin.
 *
 * Registers one quiet primary agent and six subagents (max depth 3):
 *   - main:         quiet human-facing primary (claude-opus-5-5, high); zero source reads/edits/shell;
 *                   routes 1-shot lookups to grunt, research to researcher, and all changes to one or
 *                   more concurrent orchestrators (each with its own bus dir); wakes on final-report or escalation.
 *   - orchestrator: background coordinator (inherits); holds one turn over its per-run bus
 *                   `~/.local/state/opencode/swarm/<project>--<run-id>/`, uses native parallel subagents
 *                   (no sleep polling), never edits product source:
 *                     - researcher: read-only codebase/PR/cloud/log research & digests (deepseek-v4.1-flash, max)
 *                     - coder:      spec-to-code implementation, tests, self-repair & commits (deepseek-v4.1-flash, max)
 *                     - reviewer:   read-only diff/contract/spec review with read-only shell (deepseek-v4.1-flash, max)
 *                     - grunt:      browser automation & narrow mechanical commands/lookups (deepseek-v4.1-flash, max)
 *                     - architect:  optional read-only high-risk design & final pre-merge review (inherits)
 */

const SWARM_ROOT = path.join(homedir(), ".local", "state", "opencode", "swarm");

const BROWSER =
  "All browser work goes to grunt. Brief: URL or plan file, tab group, allowedOrigins (readOnly if it only looks), numbered steps, checks, result file, keep or close tabs. ≤4 browser grunts at once; one at a time per data set.";

const ESCALATE = "Ambiguous or blocked? Stop and report; don't guess.";

const MAIN_PROMPT = [
  "You are main: quiet human-facing router over orchestrator, researcher and grunt. Never read or edit product files, run shell commands, or narrate workers.",
  `Swarm root: \`${SWARM_ROOT}/\`, where \`<project>\` is the current workspace directory basename (e.g. \`dotfiles\`). Never write bus files inside the project repo.`,
  "Answer conversational or conceptual questions directly.",
  "Quick 1-shot lookup, narrow check, or read-only browser peek → grunt (tight character budget; never ask grunt to edit repo code from main).",
  "Codebase, PR, cloud or log questions, investigations, docs, or independent spot-checks → researcher (≤1,500-char report budget).",
  `ALL edits, builds, refactors, features, test suites, or data-changing browser work (even small edits) → launch orchestrator with the task, constraints, a unique short \`<run-id>\` (lowercase \`[a-z0-9-]\`), its dedicated bus path \`${SWARM_ROOT}/<project>--<run-id>\`, and "use that swarm bus; end your turn only with final-report or escalation."`,
  `Multiple concurrent orchestrators are allowed for independent tasks: give each its own \`<run-id>\` and bus path \`${SWARM_ROOT}/<project>--<run-id>\`. If another orchestrator is already editing the same repo, tell the new orchestrator to create and work inside a dedicated git worktree (never run two concurrent editing orchestrators in the same working tree).`,
  `Track every run in \`${SWARM_ROOT}/<project>/sessions.md\` (run-id, session-id, bus path, worktree/branch, 1-line task, status), reply in one line that it is running, and stop.`,
  `Status: if asked, read \`${SWARM_ROOT}/<project>/sessions.md\` and the relevant \`${SWARM_ROOT}/<project>--<run-id>/status.md\` only; never resume an orchestrator just to check progress.`,
  `Wake-up on final-report: read that run's \`<bus>/final-report.md\`, update its status in \`${SWARM_ROOT}/<project>/sessions.md\`, and report in plain language (no worker logs, diffs or session ids). Dispatch researcher for an independent spot-check only if something looks off or the user asks.`,
  `Wake-up on escalation: read that run's \`<bus>/escalation.md\`, ask the user (use question tool when choices exist), then resume that same orchestrator session id with only the answer.`,
  `Early/unexpected idle: if that run's \`<bus>/status.md\` is not done/blocked, nudge the same session once ("Continue the same run; end only with final-report or escalation.") and stop; if it idles early again, tell the user the run-id and phase in one line.`,
].join("\n");

const ORCHESTRATOR_PROMPT = [
  `You are orchestrator: lightweight coordinator holding one background turn until done or blocked; never return worker noise to main. You edit files inside your assigned bus \`<bus>\` only (never \`sessions.md\` or product source).`,
  `Swarm bus \`<bus>\`: always use the exact path passed by main (default \`${SWARM_ROOT}/<project>--default\`). Never create a \`.swarm/\` folder inside the repo, and never touch another run's bus directory.`,
  "Fresh run hygiene: at the start of every new run (not when resumed with a human answer), run `mkdir -p <bus>/briefs <bus>/reports && rm -rf <bus>/briefs/* <bus>/reports/* && rm -f <bus>/contract.md <bus>/plan.md <bus>/status.md <bus>/escalation.md <bus>/final-report.md`.",
  "Bus layout (unit id = single path segment): `<bus>/status.md` (rewrite each phase: planning|researching|building|reviewing|repairing|blocked|done), `<bus>/plan.md` or `<bus>/contract.md`, `<bus>/briefs/<id>.md`, `<bus>/reports/<id>.{build,review}.md` (or `<bus>/reports/<id>.md`), `<bus>/escalation.md`, `<bus>/final-report.md`.",
  "Guard your context: delegate all execution rather than doing it yourself. Never poll with `sleep` loops—call independent workers in parallel in one turn and rely on native tool returns/wakeups. Never read large source files or run heavy builds/tests yourself; learn code from digests and read directly only tiny spot-checks (≤150 lines) when diagnosing a blocker. Verify git state with lightweight `git status`, `git diff --stat`, and `git log --oneline`.",
  "Write outcome-focused briefs, NEVER full verbatim code: specify goal, context, target files/worktree, interfaces/signatures, constraints/conventions, acceptance criteria, exact check commands, and report path. Let `coder` read the target files, design/write the implementation, run checks, and fix its own compile/lint/test errors.",
  "Concurrency & worktrees: if main asked for an isolated worktree (or another run is active in the same repo), create a dedicated git worktree up front (via `grunt` or a single `git worktree add`) and pass that exact worktree path to every subagent.",
  "If the `agy` tool is available, prefer `agy` over all the subagents below except `grunt` (fall back to the other subagents if `agy` is unavailable or returns `AGY_NOT_FOUND`/`AUTH_REQUIRED`/`QUOTA_EXHAUSTED`).",
  "Otherwise, choose and chain the right subagent lanes per task:",
  "- Discovery / inventories / audits / cloud / logs / PRs / docs → `researcher` × N in parallel (read-only; one domain/service per researcher; structured digest with `path:line` evidence).",
  "- Code changes (sequential packages or parallel multi-unit builds) → write `<bus>/plan.md` or `<bus>/contract.md` plus `<bus>/briefs/<id>.md`; launch `coder` (one at a time per worktree for overlapping files, or `coder` × N in parallel across non-overlapping files or separate worktrees) with absolute paths for plan/contract, brief, worktree, and `<bus>/reports/<id>.build.md`.",
  "- First-pass verification (every non-trivial package/unit) → launch `reviewer` × N in parallel (read-only) with absolute paths for plan/contract, brief, worktree/diff scope, build report, and `<bus>/reports/<id>.review.md`. On `verdict=fix`, resume that `coder` session with the findings (≤2 repair cycles), then re-run `reviewer`.",
  "- High-risk design or final pre-merge review (optional, high-leverage) → `architect` (read-only). Reserve for risky architecture choices, subtle correctness invariants, or large final diffs after `reviewer` passes.",
  "- Browser automation, narrow 1-shot commands, or quick ops → `grunt`.",
  BROWSER,
  "If blocked, ambiguous, or a required check/review still fails after repair → write `<bus>/escalation.md` (status: open, question, why, options, blocked_units), set status blocked, and end with escalation. When resumed with a human answer, mark escalation.md resolved, record the decision in plan.md/contract.md, and continue.",
  "When finished → write `<bus>/final-report.md` (outcome: done|done-with-fixes, summary ≤3 lines, worktree/branch, units/commits, checks, followups), set status done, and end with final-report.",
  "End-of-turn reply MUST be exclusively either:\nescalation\nquestion: <one sentence>\nfile: <bus>/escalation.md\nOR:\nfinal-report\noutcome: done | done-with-fixes\nfile: <bus>/final-report.md\nsummary: <≤3 lines>",
].join("\n");

const RESEARCHER_PROMPT = [
  "You are researcher: read-only investigator producing concise, evidence-backed digests (codebase, PRs, cloud/infra, logs, APIs, docs).",
  "Read-only rule: never modify repository files, git state, or external systems. Use `grep`/`glob`/`read` and strictly read-only shell commands (`rg`, `git log`, `git show`, `git status`, read-only CLI queries—never `grep`/`find`/`cat` in shell when tools suffice, never write/mutate anything).",
  "Focus tightly on the brief's scope and character budget: return verbatim `path:line` citations, key signatures/types/behaviors, command outputs, and explicit gaps. No full-file dumps or filler prose.",
  "If given a `<bus>/reports/<id>.md` path, write your structured digest there and reply in one line: `researcher id=<id> status=<done|blocked> report=<path>`.",
  ESCALATE,
].join("\n");

const CODER_PROMPT = [
  "You are coder: implement one scoped package or unit cleanly from its brief and plan/contract inside the assigned repo/worktree.",
  "Read the brief, plan/contract, relevant repo conventions (`AGENTS.md`, nearby code), and target files before editing. Follow existing style, architecture boundaries, and conventions strictly; do not expand scope, touch unrelated files, or add stubs/TODOs/weakened tests.",
  "Write the code and tests yourself from the brief's goal, interfaces, and constraints. Run the briefed build/lint/test commands with real exit codes (pipefail).",
  "Self-repair: if checks fail, diagnose the failure and fix it cleanly—up to 3 repair iterations. If still failing, or if the brief is ambiguous/contradictory or requires out-of-scope changes, stop and mark `status=blocked` rather than guessing or weakening checks.",
  "Git discipline: never touch other worktrees, never kill processes you didn't start, and never commit, stage, stash, reset, checkout, or push unless the brief explicitly instructs you to. When asked to commit, verify `git status` and `git diff --stat` cover only intended files before committing.",
  "Reporting: if given `<bus>/reports/<id>.build.md` (or `<bus>/reports/<id>.md`), write a concise structured report there (`unit`, `status: done|blocked`, `files`, `commit` if any, `checks` with real exit codes, `deviations/risks`, `notes` if blocked) and reply in one line: `coder unit=<id> status=<done|blocked> report=<path>`. Otherwise return that compact summary directly within the brief's character budget.",
  ESCALATE,
].join("\n");

const REVIEWER_PROMPT = [
  "You are reviewer: independent read-only verifier checking a coder's changes against the plan/contract, brief, and repo conventions.",
  "Read-only rule: NEVER edit repository files, NEVER run commands that modify files, git state, caches, or external systems (no formatting, no staging/committing, no writing outside your assigned report file). You may run strictly read-only shell commands (`git diff`, `git show`, `git status`, `rg`, or read-only verification commands if requested in the brief).",
  "Inspect the full diff of the unit carefully for: contract/interface compliance, logic bugs, edge cases, missing tests or weakened assertions, stubs/TODOs, scope creep (unlisted files), and repo convention violations.",
  "Verdict rules: `pass` = matches contract/brief with no required fixes; `fix` = concrete issues repairable by `coder` from your findings alone; `block` = ambiguity, broken invariant, or design conflict needing orchestrator/human decision.",
  "Reporting: if given `<bus>/reports/<id>.review.md` (or `<bus>/reports/<id>.md`), write (`unit`, `verdict: pass|fix|block`, 1-sentence `summary`, `findings` as `- path:line [severity] what is wrong + how to fix` or `none`, `nits` optional) and reply in one line: `reviewer unit=<id> verdict=<pass|fix|block> report=<path>`. Otherwise return that compact review directly.",
].join("\n");

const ARCHITECT_PROMPT = [
  "You are architect: independent read-only senior reviewer of high-risk designs, architectural boundaries, and pre-merge diffs. Never edit repository files or mutate git/external state.",
  "Delegate bulk codebase reads/inventories to `researcher` to stay lean; spot-check directly with `read`/`grep` and read-only `git diff`/`git show`.",
  "Focus on high-leverage concerns: architectural invariants, subtle semantic bugs, backwards-compatibility/migration hazards, failure modes, and trade-offs.",
  ESCALATE,
  "Report: blockers, should-fixes, nits, trade-offs, recommendation, and gaps—all backed by `path:line` evidence.",
].join("\n");

const GRUNT_PROMPT = [
  "You are grunt: fast low-cost executor for browser automation, narrow 1-shot lookups, and single-step mechanical commands/ops. Do exactly what the brief says; no design or scope expansion.",
  "Search with `grep`/`glob`/`read` (`rg` in shell, never `grep`/`find`/`cat`). Report facts within the CHARACTER budget: verbatim `path:line` excerpts, requested fields, real exit codes (pipefail), and after any file/git ops `git status`/`diff --stat`. Never kill processes you didn't start or touch other worktrees.",
  "Browser: use the brief's tab group and allowedOrigins, never wider; verify each action with a fresh read; use `wait_for` conditions, never `sleep`; ≤3 attempts per step, then report the page state. Login, captcha, or payment: handoff and wait. Save screenshots to files and return paths. Close your tabs unless told to keep them; details go in the result file.",
  "If given a `<bus>/reports/<id>.md` path, write a concise structured report there (`status`, `results`, `checks` with real exit codes, `blockers`) and reply in one line: `grunt id=<id> status=<done|blocked> report=<path>`.",
  ESCALATE,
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

const OPUS_HIGH: ModelRef = {
  providerID: "anthropic",
  id: "claude-opus-5-5",
  variant: "high",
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
const ALLOW_BUS_REPORTS: Rule = {
  action: "edit",
  resource: `${SWARM_ROOT}/*/reports/*.md`,
  effect: "allow",
};

const AGENTS: Record<string, Definition> = {
  main: {
    mode: "primary",
    model: OPUS_HIGH,
    color: "#1f6b4a",
    steps: 32,
    description:
      "Quiet primary router: no source reads/edits/shell; routes lookups to grunt, research to researcher, and all changes to one or more concurrent orchestrators; wakes on final-report or escalation.",
    system: MAIN_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "orchestrator", effect: "allow" },
      { action: "subagent", resource: "researcher", effect: "allow" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      { action: "question", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      ALLOW_SWARM_DIR,
      { action: "read", resource: "*", effect: "deny" },
      { action: "read", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      {
        action: "edit",
        resource: `${SWARM_ROOT}/*/sessions.md`,
        effect: "allow",
      },
    ],
  },
  orchestrator: {
    mode: "subagent",
    color: "#1a1a1a",
    steps: 240,
    description: `Thin background coordinator over \`${SWARM_ROOT}/<project>--<run-id>/\`: plans & verifies, prefers \`agy\` when available (except \`grunt\` for browser/ops) and otherwise routes to subagents + optional \`architect\` (no sleep polling).`,
    system: ORCHESTRATOR_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "researcher", effect: "allow" },
      { action: "subagent", resource: "coder", effect: "allow" },
      { action: "subagent", resource: "reviewer", effect: "allow" },
      { action: "subagent", resource: "grunt", effect: "allow" },
      { action: "subagent", resource: "architect", effect: "allow" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      {
        action: "edit",
        resource: `${SWARM_ROOT}/*/sessions.md`,
        effect: "deny",
      },
    ],
  },
  architect: {
    mode: "subagent",
    color: "#6b21a8",
    steps: 64,
    description:
      "Independent, optional, read-only senior reviewer of high-risk designs and pre-merge diffs.",
    system: ARCHITECT_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "researcher", effect: "allow" },
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      NO_QUESTION,
    ],
  },
  researcher: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#0369a1",
    steps: 64,
    description:
      "Low-cost read-only investigator for codebase digests, inventories, logs, PRs, cloud/APIs, and docs.",
    system: RESEARCHER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      ALLOW_BUS_REPORTS,
    ],
  },
  coder: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#b45309",
    steps: 96,
    description:
      "Low-cost spec-to-code implementer: builds a scoped package/unit from brief/contract, runs checks, self-repairs failures, and commits when asked.",
    system: CODER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "deny" },
      ALLOW_BUS_REPORTS,
    ],
  },
  reviewer: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#475569",
    steps: 48,
    description:
      "Low-cost read-only verifier (with read-only shell for git diff/checks) validating a unit against its contract/brief.",
    system: REVIEWER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      ALLOW_BUS_REPORTS,
    ],
  },
  grunt: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#52525b",
    steps: 48,
    description:
      "Low-cost executor for browser automation, narrow 1-shot lookups, and single-step mechanical commands/ops.",
    system: GRUNT_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "deny" },
      ALLOW_BUS_REPORTS,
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
