import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { CACHE_DIR, findRexBin, LIMITS_PATH, LOG_PATH, PID_PATH, STATE_PATH } from "./paths.ts";
import { collectAllLimits } from "./quotas.ts";
import { scanAllAgents } from "./rex.ts";
import type { HubState } from "./types.ts";

const AGENT_DEBOUNCE_MS = 200;
const AGENT_SAFETY_MS = 5000;
const QUOTA_REFRESH_MS = 60_000;

function log(level: "INFO" | "WARN" | "ERROR", msg: string): void {
  const line = `${new Date().toISOString()} [${level}] ${msg}\n`;
  try {
    appendFileSync(LOG_PATH, line, "utf8");
  } catch {
    // ignore log failure
  }
}

function writeJsonAtomic(targetPath: string, data: unknown): void {
  const tmp = `${targetPath}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data), "utf8");
  renameSync(tmp, targetPath);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function claimSingleton(): boolean {
  mkdirSync(CACHE_DIR, { recursive: true });
  try {
    const existing = parseInt(readFileSync(PID_PATH, "utf8").trim(), 10);
    if (existing && existing !== process.pid && isPidAlive(existing)) {
      return false;
    }
  } catch {
    // no existing pid
  }
  writeFileSync(PID_PATH, `${process.pid}\n`, "utf8");
  return true;
}

const RELEVANT_EVENTS = new Set([
  "terminal.program_status_changed",
  "terminal.program_status_removed",
  "terminal.process_changed",
  "terminal.title_changed",
  "session_label_changed",
  "session_created",
  "session_destroyed",
  "session_updated",
  "session_view_changed",
  "window_created",
  "window_closed",
  "window_focus_changed",
  "block_created",
  "block_closed",
  "split_created",
]);

async function main(): Promise<void> {
  const once = process.argv.includes("--once");

  if (!once && !claimSingleton()) {
    log("INFO", "Another daemon is already running; exiting.");
    process.exit(0);
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  log("INFO", `rex-agent-daemon started (pid=${process.pid}, once=${once})`);

  let lastStateJson = "";
  let scanInFlight = false;
  let scanQueued = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  async function refreshAgents(): Promise<void> {
    if (scanInFlight) {
      scanQueued = true;
      return;
    }
    scanInFlight = true;
    try {
      const { agents, hosts } = await scanAllAgents();
      const state: HubState = {
        version: 1,
        updated_at: new Date().toISOString(),
        daemon_pid: process.pid,
        agents,
        hosts,
      };
      const compareKey = JSON.stringify({ agents, hosts });
      if (compareKey !== lastStateJson) {
        lastStateJson = compareKey;
        writeJsonAtomic(STATE_PATH, state);
      }
    } catch (err) {
      log("WARN", `refreshAgents failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      scanInFlight = false;
      if (scanQueued) {
        scanQueued = false;
        void refreshAgents();
      }
    }
  }

  function scheduleAgentRefresh(): void {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void refreshAgents();
    }, AGENT_DEBOUNCE_MS);
  }

  let quotaInFlight = false;
  async function refreshQuotas(): Promise<void> {
    if (quotaInFlight) return;
    quotaInFlight = true;
    try {
      const limits = await collectAllLimits();
      writeJsonAtomic(LIMITS_PATH, limits);
    } catch (err) {
      log("WARN", `refreshQuotas failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      quotaInFlight = false;
    }
  }

  if (once) {
    await Promise.all([refreshAgents(), refreshQuotas()]);
    log("INFO", "one-shot refresh complete");
    return;
  }

  void refreshAgents();
  void refreshQuotas();

  const safetyInterval = setInterval(() => void refreshAgents(), AGENT_SAFETY_MS);
  const quotaInterval = setInterval(() => void refreshQuotas(), QUOTA_REFRESH_MS);

  let stopping = false;
  let eventsChild: ReturnType<typeof spawn> | null = null;

  function startEventsStream(): void {
    if (stopping) return;
    const rexBin = findRexBin();
    const child = spawn(rexBin, ["events", "--all", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    eventsChild = child;

    let buf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line) as { type?: string; event?: string };
          const kind = ev.type ?? ev.event ?? "";
          if (!kind || RELEVANT_EVENTS.has(kind)) {
            scheduleAgentRefresh();
          }
        } catch {
          scheduleAgentRefresh();
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) log("WARN", `rex events stderr: ${msg}`);
    });

    child.on("exit", (code, signal) => {
      eventsChild = null;
      if (stopping) return;
      log("WARN", `rex events exited (code=${code}, signal=${signal}); reconnecting in 2s`);
      setTimeout(startEventsStream, 2000);
    });
  }

  startEventsStream();

  const shutdown = (sig: string) => {
    stopping = true;
    clearInterval(safetyInterval);
    clearInterval(quotaInterval);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (eventsChild) eventsChild.kill();
    try {
      const current = parseInt(readFileSync(PID_PATH, "utf8").trim(), 10);
      if (current === process.pid) unlinkSync(PID_PATH);
    } catch {
      // ignore
    }
    log("INFO", `daemon shutting down on ${sig}`);
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (err) => {
    log("ERROR", `uncaughtException: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  });
  process.on("unhandledRejection", (reason) => {
    log("ERROR", `unhandledRejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`);
  });
}

void main();
