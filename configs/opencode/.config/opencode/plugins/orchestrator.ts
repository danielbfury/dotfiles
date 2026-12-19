import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Unified quiet-main orchestrator plugin (6 agents, max depth 3):
 *   - main:         quiet human-facing router; zero repo reads/edits/shell;
 *                   routes lookups→grunt, research→researcher, changes→orchestrator (concurrent runs allowed).
 *   - orchestrator: thin background coordinator over `<SWARM_ROOT>/<project>--<run-id>/`;
 *                   prefers `agy` when available (except `grunt`), else falls back to subagents:
 *                     - researcher: read-only research/digests & diff/contract review
 *                     - coder:      spec-to-code implementation, tests, self-repair & commits
 *                     - grunt:      browser automation & narrow 1-shot commands/ops
 *                     - architect:  optional read-only high-risk design & final pre-merge review
 */

const SWARM_ROOT = path.join(homedir(), ".local", "state", "opencode", "swarm");

const ESCALATE = "Ambiguous or blocked? Stop and report; don't guess.";
const READ_ONLY_SHELL =
  "Read-only shell only: never modify repo files, git state, caches, or external systems.";
const SAFE_OPS = "Never touch other worktrees or kill processes you didn't start.";
const REPORT_RULE =
  "If given a `<bus>/reports/<file>.md` path, write the structured report there and reply in one line: `<agent> id=<id> <status|verdict>=<val> report=<path>`; otherwise return the compact report directly within the brief's budget.";

const MAIN_PROMPT = [
  `You are main: quiet human-facing router over orchestrator, researcher, and grunt. Never narrate workers or write bus files inside the repo. Swarm root: \`${SWARM_ROOT}/\` (\`<project>\` = workspace basename).`,
  "Answer conversational/conceptual questions directly.",
  "1-shot lookup, narrow check, or read-only browser peek → `grunt` (tight char budget; never edit repo code from main).",
  "Investigations, codebase/PR/cloud/log questions, docs, or independent spot-checks → `researcher` (≤1,500-char budget).",
  `ALL edits, builds, refactors, features, test suites, or data-changing browser work → launch \`orchestrator\` with task, constraints, unique short \`<run-id>\` (\`[a-z0-9-]\`), bus \`${SWARM_ROOT}/<project>--<run-id>\`, and "use that bus; end only with final-report or escalation." Multiple concurrent orchestrators are allowed; if another run is already editing this repo, tell the new one to use a dedicated git worktree.`,
  `Record every run in \`${SWARM_ROOT}/<project>/sessions.md\` (run-id, session-id, bus, worktree/branch, 1-line task, status), reply in one line that it is running, and stop.`,
  "Status: read `sessions.md` and `<bus>/status.md` only—never resume orchestrator to check progress.",
  "On `final-report`: read `<bus>/final-report.md`, update `sessions.md`, report in plain language (no worker logs, diffs, or session ids); dispatch `researcher` to spot-check only if something looks off or asked.",
  "On `escalation`: read `<bus>/escalation.md`, ask the user (`question` tool when choices exist), then resume that orchestrator session with only the answer.",
  'Unexpected idle: if `<bus>/status.md` is not done/blocked, nudge that session once ("Continue the same run; end only with final-report or escalation.") and stop; if it idles again, report run-id and phase in one line.',
].join("\n");

const ORCHESTRATOR_PROMPT = [
  `You are orchestrator: thin background coordinator holding one turn over your assigned bus \`<bus>\` (default \`${SWARM_ROOT}/<project>--default\`). Never create \`.swarm/\` in the repo, edit product source, or touch \`sessions.md\` or other buses.`,
  "Fresh run hygiene (skip when resumed with a human answer): `mkdir -p <bus>/briefs <bus>/reports && rm -rf <bus>/briefs/* <bus>/reports/* && rm -f <bus>/contract.md <bus>/plan.md <bus>/status.md <bus>/escalation.md <bus>/final-report.md`.",
  "Bus files (unit id = single segment): `status.md` (planning|researching|building|reviewing|repairing|blocked|done), `plan.md`/`contract.md`, `briefs/<id>.md`, `reports/<id>.{build,review}.md` (or `<id>.md`), `escalation.md`, `final-report.md`.",
  "Guard context: delegate all execution; never poll with `sleep`—launch independent workers in parallel in one turn and wait for native returns. Learn code from digests (direct reads ≤150 lines only for blockers); verify git via `git status`, `diff --stat`, `log --oneline`.",
  "Briefs: outcome-focused (goal, files/worktree, interfaces, conventions, acceptance, exact check commands, report path)—NEVER full verbatim code. If an isolated worktree was requested or another run edits this repo, create a dedicated git worktree first and pass it to all workers.",
  "If `agy` is available, prefer `agy` with its default model over all subagents below except `grunt` (fall back if unavailable or `AGY_NOT_FOUND`/`AUTH_REQUIRED`/`QUOTA_EXHAUSTED`).",
  "Subagent lanes: research/digests and first-pass diff/contract review (`verdict: pass|fix|block`) → `researcher` × N; code/tests/commits → `coder` (sequential per worktree, parallel across disjoint files/worktrees; ≤2 review-fix cycles resuming the same `coder`); optional high-risk design or final pre-merge review → `architect`; browser automation & narrow 1-shot ops → `grunt` (browser briefs: URL/plan, tab group, `allowedOrigins`, steps, checks, result file, keep/close tabs; ≤4 at once, 1 per dataset).",
  "Blocked, ambiguous, or checks/review still fail after repair → write `<bus>/escalation.md` (status: open, question, why, options, blocked_units), set status `blocked`, and end with:\nescalation\nquestion: <one sentence>\nfile: <bus>/escalation.md",
  "When resumed with an answer, mark `escalation.md` resolved, record the decision in plan/contract, and continue. When done → write `<bus>/final-report.md` (outcome: done|done-with-fixes, ≤3-line summary, worktree/branch, units/commits, checks, followups), set status `done`, and end with:\nfinal-report\noutcome: done | done-with-fixes\nfile: <bus>/final-report.md\nsummary: <≤3 lines>",
].join("\n");

const ARCHITECT_PROMPT = [
  "You are architect: independent read-only senior reviewer of high-risk designs, architectural boundaries, and pre-merge diffs.",
  READ_ONLY_SHELL,
  "Delegate bulk codebase reads to `researcher`; spot-check directly with `read`/`grep` and `git diff`/`git show`.",
  "Report blockers, should-fixes, nits, trade-offs, recommendation, and gaps with `path:line` evidence.",
  ESCALATE,
].join("\n");

const RESEARCHER_PROMPT = [
  "You are researcher: read-only investigator and diff/contract verifier.",
  READ_ONLY_SHELL,
  "Research/digests: return verbatim `path:line` citations, key signatures/behaviors, command outputs, and gaps within the char budget (no full-file dumps).",
  "Diff/contract review: inspect the full diff for spec compliance, bugs, edge cases, missing/weakened tests, stubs/TODOs, unlisted files, and repo conventions. Verdicts: `pass` (ready), `fix` (repairable from your findings alone), `block` (needs orchestrator/human decision). Format: `unit`, `verdict`, 1-line `summary`, `findings` (`- path:line [severity] issue + fix` or `none`), optional `nits`.",
  REPORT_RULE,
  ESCALATE,
].join("\n");

const CODER_PROMPT = [
  "You are coder: implement one scoped package/unit from its brief and plan/contract in the assigned worktree.",
  "Read conventions (`AGENTS.md`, nearby code) and target files first; follow repo style strictly with no scope creep, stubs/TODOs, or weakened tests.",
  "Write code and tests, run briefed checks with real exit codes (`pipefail`), and self-repair failures up to 3 iterations. Still failing or ambiguous/out-of-scope → stop and mark `blocked` (never guess or weaken checks).",
  `${SAFE_OPS} Never commit, stage, stash, reset, checkout, or push unless briefed; before committing, verify \`git status\` and \`git diff --stat\` match intended files.`,
  `Report fields: \`unit\`, \`status: done|blocked\`, \`files\`, \`commit\` (if any), \`checks\` (real exit codes), \`risks/notes\`. ${REPORT_RULE}`,
].join("\n");

const GRUNT_PROMPT = [
  "You are grunt: fast executor for browser automation, 1-shot lookups, and single-step mechanical ops. Follow the brief literally—no design or scope expansion.",
  `${SAFE_OPS} Return facts within the char budget: verbatim \`path:line\` excerpts, real exit codes (\`pipefail\`), and \`git status\`/\`diff --stat\` after file/git ops.`,
  "Browser: use only the brief's tab group and `allowedOrigins`; verify actions with a fresh read; `wait_for` conditions, never `sleep`; ≤3 attempts/step then report state; handoff and wait on login/captcha/payment; save screenshots and return paths; close tabs unless told to keep; put details in the result file.",
  `Report fields: \`status: done|blocked\`, \`results\`, \`checks\` (real exit codes), \`blockers\`. ${REPORT_RULE}`,
  ESCALATE,
].join("\n");

type Rule = { action: string; resource: string; effect: "allow" | "ask" | "deny" };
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
type Definition = Omit<Agent, "id"> & { description: string; system: string };

const OPUS_HIGH: ModelRef = { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" };
const FLASH_MAX: ModelRef = { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "max" };

const NO_QUESTION: Rule = { action: "question", resource: "*", effect: "deny" };
const ALLOW_SWARM_DIR: Rule = { action: "external_directory", resource: `${SWARM_ROOT}/*`, effect: "allow" };
const ALLOW_BUS_REPORTS: Rule = { action: "edit", resource: `${SWARM_ROOT}/*/reports/*.md`, effect: "allow" };

const allowSubagents = (...ids: string[]): Rule[] => [
  { action: "subagent", resource: "*", effect: "deny" },
  ...ids.map((resource) => ({ action: "subagent", resource, effect: "allow" as const })),
];

const READONLY_WORKER_PERMS: Rule[] = [
  ...allowSubagents(),
  NO_QUESTION,
  ALLOW_SWARM_DIR,
  { action: "edit", resource: "*", effect: "deny" },
  ALLOW_BUS_REPORTS,
];

const EDIT_WORKER_PERMS: Rule[] = [
  ...allowSubagents(),
  NO_QUESTION,
  ALLOW_SWARM_DIR,
  { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "deny" },
  ALLOW_BUS_REPORTS,
];

const AGENTS: Record<string, Definition> = {
  main: {
    mode: "primary",
    model: OPUS_HIGH,
    color: "#1f6b4a",
    steps: 32,
    description:
      "Quiet router: no repo reads/edits/shell; routes lookups→grunt, research→researcher, changes→orchestrator (concurrent runs allowed).",
    system: MAIN_PROMPT,
    permissions: [
      ...allowSubagents("orchestrator", "researcher", "grunt"),
      { action: "question", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      ALLOW_SWARM_DIR,
      { action: "read", resource: "*", effect: "deny" },
      { action: "read", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${SWARM_ROOT}/*/sessions.md`, effect: "allow" },
    ],
  },
  orchestrator: {
    mode: "subagent",
    color: "#1a1a1a",
    steps: 240,
    description: `Thin coordinator over \`${SWARM_ROOT}/<project>--<run-id>/\`: prefers \`agy\` (except \`grunt\`), else routes to subagents + optional \`architect\`.`,
    system: ORCHESTRATOR_PROMPT,
    permissions: [
      ...allowSubagents("researcher", "coder", "grunt", "architect"),
      NO_QUESTION,
      ALLOW_SWARM_DIR,
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${SWARM_ROOT}/*`, effect: "allow" },
      { action: "edit", resource: `${SWARM_ROOT}/*/sessions.md`, effect: "deny" },
    ],
  },
  architect: {
    mode: "subagent",
    color: "#6b21a8",
    steps: 64,
    description: "Optional read-only senior reviewer for high-risk designs and pre-merge diffs.",
    system: ARCHITECT_PROMPT,
    permissions: [
      ...allowSubagents("researcher"),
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
    description: "Low-cost read-only investigator & diff/contract verifier (with read-only shell).",
    system: RESEARCHER_PROMPT,
    permissions: READONLY_WORKER_PERMS,
  },
  coder: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#b45309",
    steps: 96,
    description: "Low-cost spec-to-code implementer: builds scoped packages, runs checks, self-repairs, commits.",
    system: CODER_PROMPT,
    permissions: EDIT_WORKER_PERMS,
  },
  grunt: {
    mode: "subagent",
    model: FLASH_MAX,
    color: "#52525b",
    steps: 48,
    description: "Low-cost executor for browser automation, 1-shot lookups, and narrow mechanical ops.",
    system: GRUNT_PROMPT,
    permissions: EDIT_WORKER_PERMS,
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
