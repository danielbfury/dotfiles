import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { runApp } from "tui";
import { findRexBin, LIMITS_PATH, PID_PATH, STATE_PATH } from "./paths.ts";
import { createUIModel, handleHubKey, renderHub, type UIMode } from "./render.ts";
import { jumpToAgent } from "./rex.ts";
import type {
  AgentRow,
  AgentState,
  GitStatus,
  HubState,
  LimitsState,
  ProviderBalance,
  ProviderLimit,
  QuotaWindow,
  RemoteHostState,
  TodayStats,
} from "./types.ts";

function parseArgs(): {
  mode: UIMode;
  waitingOnly: boolean;
  jumpWaiting: boolean;
  daemonCmd: string[];
} {
  const args = process.argv.slice(2);
  const mode: UIMode = args.includes("--modal") ? "modal" : "sidebar";
  const waitingOnly = args.includes("--waiting");
  const jumpWaiting = args.includes("--jump-waiting");
  const daemonFlagIdx = args.indexOf("--daemon-bin");
  if (daemonFlagIdx >= 0 && args[daemonFlagIdx + 1]) {
    return { mode, waitingOnly, jumpWaiting, daemonCmd: [args[daemonFlagIdx + 1]] };
  }
  const siblingBin = join(dirname(process.execPath), "rex-agent-daemon");
  if (existsSync(siblingBin)) {
    return { mode, waitingOnly, jumpWaiting, daemonCmd: [siblingBin] };
  }
  const siblingTs = join(dirname(process.argv[1] || "."), "daemon.ts");
  return {
    mode,
    waitingOnly,
    jumpWaiting,
    daemonCmd: [process.execPath.endsWith("node") ? process.execPath : "/opt/homebrew/bin/node", siblingTs],
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asOptStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asOptNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseState(raw: unknown): HubState | null {
  const r = asRecord(raw);
  if (!r) return null;
  const rawAgents = Array.isArray(r.agents) ? r.agents : [];
  const agents: AgentRow[] = [];
  for (const item of rawAgents) {
    const a = asRecord(item);
    if (!a) continue;
    const rawGit = asRecord(a.git);
    const git: GitStatus | null = rawGit
      ? {
          branch: asStr(rawGit.branch, "?"),
          changed: asNum(rawGit.changed),
          ahead: asNum(rawGit.ahead),
          behind: asNum(rawGit.behind),
        }
      : null;
    const st = asStr(a.state, "idle");
    const state: AgentState =
      st === "blocked" || st === "error" || st === "done" || st === "working" || st === "idle"
        ? st
        : "idle";
    agents.push({
      server: asOptStr(a.server),
      session_id: asStr(a.session_id),
      window_id: asStr(a.window_id),
      window_index: asNum(a.window_index, 1),
      block_id: asStr(a.block_id),
      session: asStr(a.session),
      window_label: asStr(a.window_label),
      title: asStr(a.title),
      display_name: asStr(a.display_name, asStr(a.session, asStr(a.app))),
      has_custom_title: a.has_custom_title === true,
      pane_position: asStr(a.pane_position),
      app: asStr(a.app, "unknown"),
      state,
      kind: asStr(a.kind),
      msg: asStr(a.msg),
      cwd: asStr(a.cwd),
      updated: asStr(a.updated),
      focused: a.focused === true,
      git,
    });
  }
  const rawHosts = Array.isArray(r.hosts) ? r.hosts : [];
  const hosts: RemoteHostState[] = [];
  for (const item of rawHosts) {
    const h = asRecord(item);
    if (!h) continue;
    hosts.push({
      label: asStr(h.label),
      reachable: h.reachable !== false,
      error: typeof h.error === "string" ? h.error : undefined,
    });
  }
  return {
    version: asNum(r.version, 1),
    updated_at: asStr(r.updated_at),
    daemon_pid: asNum(r.daemon_pid),
    agents,
    hosts,
  };
}

function parseLimits(raw: unknown): LimitsState | null {
  const r = asRecord(raw);
  if (!r) return null;
  const rawProviders = Array.isArray(r.providers) ? r.providers : [];
  const providers: ProviderLimit[] = [];
  for (const item of rawProviders) {
    const p = asRecord(item);
    if (!p) continue;
    const rawWindows = Array.isArray(p.windows) ? p.windows : [];
    const windows: QuotaWindow[] = [];
    for (const wItem of rawWindows) {
      const w = asRecord(wItem);
      if (!w) continue;
      windows.push({
        id: asStr(w.id),
        label: asStr(w.label),
        used_pct: asNum(w.used_pct),
        resets_at: asOptStr(w.resets_at),
        window_minutes: asOptNum(w.window_minutes),
        pace_summary: asOptStr(w.pace_summary),
        status: asOptStr(w.status),
      });
    }
    const rawRateLimited = asRecord(p.rate_limited);
    const rate_limited = rawRateLimited
      ? {
          window: asStr(rawRateLimited.window, "limit"),
          resets_at: asOptStr(rawRateLimited.resets_at),
        }
      : null;
    const rawBal = asRecord(p.balance);
    const balance: ProviderBalance | null = rawBal
      ? {
          label: asStr(rawBal.label, "Balance"),
          amount: asNum(rawBal.amount),
          currency: asStr(rawBal.currency, "USD"),
        }
      : null;
    const rawToday = asRecord(p.today);
    const today: TodayStats | null = rawToday
      ? {
          in_tokens: asNum(rawToday.in_tokens),
          out_tokens: asNum(rawToday.out_tokens),
          cost_usd: asOptNum(rawToday.cost_usd),
          sessions: typeof rawToday.sessions === "number" ? rawToday.sessions : undefined,
        }
      : null;
    providers.push({
      id: asStr(p.id),
      name: asStr(p.name, asStr(p.id)),
      account: asOptStr(p.account),
      active: p.active === true,
      plan: asOptStr(p.plan),
      source: asStr(p.source),
      windows,
      rate_limited,
      balance,
      today,
      week_cost_usd: asOptNum(p.week_cost_usd),
      month_cost_usd: asOptNum(p.month_cost_usd),
      error: asOptStr(p.error),
      updated_at: asStr(p.updated_at),
    });
  }
  return {
    version: asNum(r.version, 1),
    updated_at: asStr(r.updated_at),
    codexbar_available: r.codexbar_available === true,
    providers,
  };
}

function readStateFile(): HubState | null {
  try {
    return parseState(JSON.parse(readFileSync(STATE_PATH, "utf8")));
  } catch {
    return null;
  }
}

function readLimitsFile(): LimitsState | null {
  try {
    return parseLimits(JSON.parse(readFileSync(LIMITS_PATH, "utf8")));
  } catch {
    return null;
  }
}

function mtimeOf(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function isDaemonRunning(): boolean {
  try {
    const pid = parseInt(readFileSync(PID_PATH, "utf8").trim(), 10);
    if (!Number.isFinite(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnDaemon(daemonCmd: string[], extraArgs: string[] = []): void {
  const [bin, ...baseArgs] = daemonCmd;
  if (!bin) return;
  try {
    const child = spawn(bin, [...baseArgs, ...extraArgs], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch {
    // ignore spawn error
  }
}

async function main(): Promise<void> {
  const { mode, waitingOnly, jumpWaiting, daemonCmd } = parseArgs();
  if (!isDaemonRunning()) {
    spawnDaemon(daemonCmd);
  }

  if (jumpWaiting) {
    const state = readStateFile();
    const waiting = (state?.agents ?? []).filter((a) => a.state === "blocked");
    if (waiting.length === 1) {
      await jumpToAgent(waiting[0], false);
      process.exit(0);
    }
    process.exit(1);
  }

  const model = createUIModel(mode, waitingOnly);
  model.state = readStateFile();
  model.limits = readLimitsFile();

  let stateMtime = mtimeOf(STATE_PATH);
  let limitsMtime = mtimeOf(LIMITS_PATH);
  let timer: ReturnType<typeof setInterval> | null = null;

  const app = runApp({
    mouse: true,
    view: (frame) => renderHub(frame, model),
    keys: (key) =>
      handleHubKey(key, model, {
        onJump: (agent: AgentRow) => {
          const raiseApp = mode === "sidebar";
          if (mode === "modal") {
            const rexBin = findRexBin();
            const serverArgs = agent.server ? ["-S", agent.server] : [];
            if (agent.block_id) {
              spawn(rexBin, [...serverArgs, "focus", "-s", agent.session_id, agent.block_id], {
                detached: true,
                stdio: "ignore",
              }).unref();
            }
            void jumpToAgent(agent, false).finally(() => {
              if (timer) clearInterval(timer);
              app.exit(0);
            });
          } else {
            model.statusBanner = `→ ${agent.app} · ${agent.display_name}`;
            app.redraw();
            void jumpToAgent(agent, raiseApp).then((res) => {
              if (res.warning) {
                model.statusBanner = `! ${res.warning}`;
                app.redraw();
                return;
              }
              setTimeout(() => {
                if (model.statusBanner.startsWith("→ ")) {
                  model.statusBanner = "";
                  app.redraw();
                }
              }, 1200);
            });
          }
        },
        onRefresh: () => {
          spawnDaemon(daemonCmd, ["--once"]);
          app.redraw();
        },
        onQuit: () => {
          if (timer) clearInterval(timer);
          app.exit(0);
        },
      }),
    onSignal: () => {
      if (timer) clearInterval(timer);
    },
  });

  let lastDaemonCheck = Date.now();
  timer = setInterval(() => {
    let changed = false;
    const now = Date.now();
    if (now - lastDaemonCheck >= 5000) {
      lastDaemonCheck = now;
      if (!isDaemonRunning()) {
        spawnDaemon(daemonCmd);
      }
    }
    const sm = mtimeOf(STATE_PATH);
    if (sm !== stateMtime) {
      stateMtime = sm;
      const fresh = readStateFile();
      if (fresh) {
        model.state = fresh;
        if (model.statusBanner === "Refreshing…") model.statusBanner = "";
        changed = true;
      }
    }
    const lm = mtimeOf(LIMITS_PATH);
    if (lm !== limitsMtime) {
      limitsMtime = lm;
      const fresh = readLimitsFile();
      if (fresh) {
        model.limits = fresh;
        if (model.statusBanner === "Refreshing…") model.statusBanner = "";
        changed = true;
      }
    }
    if (changed) {
      app.redraw();
    }
  }, 300);
}

void main();
