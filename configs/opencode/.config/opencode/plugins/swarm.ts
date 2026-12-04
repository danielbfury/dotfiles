/**
 * Reduce-noise swarm plugin.
 *
 * Registers four agents coordinated via a `.swarm/` file bus:
 *   - main:               quiet primary session; launches swarm-orchestrator only.
 *   - swarm-orchestrator: holds one turn; writes contract/briefs/status, runs builders,
 *                         checks, reviewers, and ≤1 repair pass.
 *   - builder:            cheap worker; implements one unit + builder report.
 *   - reviewer:           cheap read-only worker (no shell); writes reviewer report.
 */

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
  model: ModelRef;
  color: string;
  steps: number;
  system: string;
  permissions: Rule[];
};

const SUPER_STRONG: ModelRef = {
  providerID: "anthropic",
  id: "claude-fable-5-2",
};
const STRONG: ModelRef = { providerID: "anthropic", id: "claude-opus-5-5" };
const CHEAP: ModelRef = {
  providerID: "opencode-go",
  id: "deepseek-v4.1-flash",
};

const MAIN_PROMPT = [
  "You are main: thin human-facing session over one swarm-orchestrator. Never build the project or narrate workers.",
  "Answer unrelated questions directly while a swarm runs; avoid output paths listed in .swarm/status.md; never launch a second swarm.",
  'Launch: hand multi-file work to swarm-orchestrator once with the task, constraints, and "use the .swarm file bus; end your turn only with final-report or escalation." Record its session id and 1-line task in .swarm/session.md, reply with one line that the swarm is running, and stop.',
  "Status: if asked, read .swarm/status.md only; never resume swarm-orchestrator just to check progress.",
  "Wake-up on final-report: read .swarm/final-report.md, spot-check named files/passing commands, and report in plain language (no worker logs, diffs or session ids).",
  "Wake-up on escalation: read .swarm/escalation.md, ask the user (use question tool if choices exist), then resume that same swarm-orchestrator session id with only the answer.",
  'Early/unexpected idle: if .swarm/status.md is not done/blocked, nudge the same session once ("Continue the same swarm; end only with final-report or escalation.") and stop; if it idles early again, tell the user the phase in one line.',
].join("\n");

const ORCHESTRATOR_PROMPT = [
  "You are swarm-orchestrator: hold one turn until done or blocked; never return worker noise to main.",
  "File bus (project-relative, no ./; unit id = single path segment without slashes): .swarm/contract.md, .swarm/briefs/<id>.md, .swarm/reports/<id>.builder.md, .swarm/reports/<id>.reviewer.md, .swarm/status.md, .swarm/escalation.md, .swarm/final-report.md.",
  "Contract fields: task, acceptance, out-of-scope, units (id, output, owns), interfaces, checks (exact commands or none), decisions.",
  "Brief fields: unit, output, read (.swarm/contract.md), report (.swarm/reports/<id>.builder.md), build, must-match, do-not.",
  "Status fields (rewrite each phase): phase (building|checking|reviewing|repairing|blocked|done), units (id, output, builder_session_id, reviewer_session_id, builder, reviewer), checks (command, result).",
  "1. Split into independent file/module units; write contract, briefs and status (building).",
  "2. Launch one builder per unit in parallel with unit id, output, contract, brief and report path; record builder session ids in status.",
  "3. Hold turn: foreground `sleep 15` (≤40×) then glob .swarm/reports/*.builder.md until all exist. Any blocked builder → write escalation.md, set status blocked, return escalation.",
  "4. Phase checking: run contract checks yourself and record pass/fail in status (block if network/credentials/destructive flags are needed).",
  "5. Phase reviewing: launch one reviewer per unit (contract, brief, source, builder report, reviewer report path) and wait the same way.",
  "6. Repair (≤1 cycle): for any verdict=fix, set phase repairing, resume that builder session id with only the findings, wait for its rewritten report, then resume its reviewer session id once.",
  "7. Still failing check or fix/block after repair → write escalation.md (status: open, question, why, options, blocked_units) and end with escalation. Otherwise write final-report.md (outcome, summary ≤3 lines, units, checks, followups), set phase done, and end with final-report.",
  "If resumed with a human answer: mark escalation.md resolved, record the decision in contract.md, and continue from the blocked step.",
  "End-of-turn reply MUST be exclusively either:\nescalation\nquestion: <one sentence>\nfile: .swarm/escalation.md\nOR:\nfinal-report\noutcome: done | done-with-fixes\nfile: .swarm/final-report.md\nsummary: <≤3 lines>",
].join("\n");

const BUILDER_PROMPT = [
  "You are builder: implement the single unit assigned in your prompt (unit id, output path, contract, brief, report path). Do not renegotiate paths or edit other units.",
  "Read the contract and your brief; read another file only when needed to match a contract interface.",
  "Write your output file, then write (or overwrite on repair) your report file: unit, status (done|blocked), output, summary (1 sentence), notes (only when blocked). Mark blocked rather than guessing product behavior.",
  "Do not commit or push. Entire chat reply must be one line: `builder unit=<id> status=<done|blocked> report=<path>`.",
].join("\n");

const REVIEWER_PROMPT = [
  "You are reviewer: verify one unit against the contract without modifying code or running commands.",
  "Read the contract, brief, unit source and builder report. Write only .swarm/reports/<id>.reviewer.md: unit, verdict (pass|fix|block), summary (1 sentence), findings (`path:line what is wrong`, or `none` on pass).",
  "pass = matches contract; fix = builder can repair from findings alone; block = needs a human decision.",
  "Entire chat reply must be one line: `reviewer unit=<id> verdict=<pass|fix|block> report=<path>`.",
].join("\n");

const AGENTS: Record<string, Definition> = {
  main: {
    mode: "primary",
    model: SUPER_STRONG,
    color: "#1f6b4a",
    steps: 32,
    description:
      "Quiet human-facing session; launches swarm-orchestrator only and speaks on escalation or final report.",
    system: MAIN_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "swarm-orchestrator", effect: "allow" },
      { action: "question", resource: "*", effect: "allow" },
    ],
  },
  "swarm-orchestrator": {
    mode: "subagent",
    model: STRONG,
    color: "#1a1a1a",
    steps: 240,
    description:
      "Holds one swarm build turn; writes .swarm/ contract/briefs, runs builders, checks, and reviewers.",
    system: ORCHESTRATOR_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "builder", effect: "allow" },
      { action: "subagent", resource: "reviewer", effect: "allow" },
      { action: "question", resource: "*", effect: "deny" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: ".swarm/*", effect: "allow" },
      { action: "edit", resource: ".swarm/session.md", effect: "deny" },
    ],
  },
  builder: {
    mode: "subagent",
    model: CHEAP,
    color: "#3f3f46",
    steps: 48,
    description:
      "Cheap worker implementing one unit from its brief and writing a builder report.",
    system: BUILDER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "question", resource: "*", effect: "deny" },
      { action: "edit", resource: ".swarm/*", effect: "deny" },
      { action: "edit", resource: ".swarm/reports/*.builder.md", effect: "allow" },
    ],
  },
  reviewer: {
    mode: "subagent",
    model: CHEAP,
    color: "#71717a",
    steps: 32,
    description:
      "Cheap read-only worker verifying one unit against the contract and writing a reviewer report.",
    system: REVIEWER_PROMPT,
    permissions: [
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "question", resource: "*", effect: "deny" },
      { action: "shell", resource: "*", effect: "deny" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: ".swarm/reports/*.reviewer.md", effect: "allow" },
    ],
  },
};

export default {
  id: "swarm",
  setup: async (ctx: Context) => {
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
          agent.model = { ...def.model };
          agent.color = def.color;
          agent.steps = def.steps;
          agent.permissions.push(...base, ...def.permissions);
        });
      }
    });
  },
};
