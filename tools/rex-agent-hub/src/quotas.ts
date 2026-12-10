import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { findCodexBarBin, findOpenCodeBin, HOME } from "./paths.ts";
import type { LimitsState, ProviderLimit, QuotaWindow, TodayStats } from "./types.ts";

const execFileAsync = promisify(execFile);

async function runExec(
  bin: string,
  args: string[],
  timeoutMs = 15000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : e.message ?? "exec failed",
    };
  }
}

interface CodexBarWindow {
  usedPercent?: number;
  windowMinutes?: number | null;
  resetsAt?: string | null;
  resetDescription?: string | null;
}

interface CodexBarPace {
  summary?: string;
}

interface CodexBarEntry {
  provider: string;
  source?: string;
  error?: { message?: string };
  rateWindowLabels?: {
    primary?: string;
    secondary?: string;
    tertiary?: string;
  };
  pace?: {
    primary?: CodexBarPace;
    secondary?: CodexBarPace;
    tertiary?: CodexBarPace;
  };
  usage?: {
    updatedAt?: string;
    accountEmail?: string;
    loginMethod?: string;
    primary?: CodexBarWindow | null;
    secondary?: CodexBarWindow | null;
    tertiary?: CodexBarWindow | null;
    extraRateWindows?: Array<{
      id?: string;
      title?: string;
      window?: CodexBarWindow | null;
    }>;
    providerCost?: {
      used?: number;
      balance?: number;
      limit?: number;
      currencyCode?: string;
      period?: string;
    } | null;
  };
}

function isRealReset(resetsAt: string | null | undefined): string | null {
  if (!resetsAt) return null;
  const ts = Date.parse(resetsAt);
  if (!Number.isFinite(ts) || ts <= 86400_000) return null;
  return resetsAt;
}

function clampPct(v: number | undefined | null): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function windowLabelFromMinutes(mins: number | null | undefined, fallback: string): string {
  if (mins === 300) return "5h";
  if (mins === 10080) return "7d";
  if (mins === 43200) return "30d";
  return fallback;
}

export function parseCodexBarEntry(entry: CodexBarEntry): ProviderLimit {
  const nowIso = new Date().toISOString();
  const providerNames: Record<string, string> = {
    antigravity: "Antigravity",
    opencodego: "OpenCode Go+",
    opencode: "OpenCode",
    claude: "Claude",
    codex: "Codex",
    pi: "Pi",
  };

  const base: ProviderLimit = {
    id: entry.provider,
    name: providerNames[entry.provider] ?? entry.provider,
    account: entry.usage?.accountEmail ?? null,
    plan: entry.usage?.loginMethod ?? null,
    source: entry.source ? `codexbar:${entry.source}` : "codexbar",
    windows: [],
    balance: null,
    today: null,
    error: entry.error?.message ?? null,
    updated_at: entry.usage?.updatedAt ?? nowIso,
  };

  if (entry.error || !entry.usage) {
    return base;
  }

  const u = entry.usage;
  const labels = entry.rateWindowLabels ?? {};

  if (entry.provider === "antigravity" && u.extraRateWindows?.length) {
    for (const extra of u.extraRateWindows) {
      if (!extra.window) continue;
      const title = (extra.title ?? extra.id ?? "window")
        .replace(/5-hour/i, "5h")
        .replace(/weekly/i, "7d")
        .replace(/Claude\/GPT/i, "3P");
      base.windows.push({
        id: extra.id ?? title,
        label: title,
        used_pct: clampPct(extra.window.usedPercent),
        resets_at: isRealReset(extra.window.resetsAt),
        window_minutes: extra.window.windowMinutes ?? null,
        pace_summary: null,
      });
    }
  } else {
    const slots: Array<{
      id: string;
      win: CodexBarWindow | null | undefined;
      fallback: string;
      pace?: CodexBarPace;
    }> = [
      { id: "primary", win: u.primary, fallback: labels.primary ?? "5h", pace: entry.pace?.primary },
      { id: "secondary", win: u.secondary, fallback: labels.secondary ?? "7d", pace: entry.pace?.secondary },
      { id: "tertiary", win: u.tertiary, fallback: labels.tertiary ?? "30d", pace: entry.pace?.tertiary },
    ];

    for (const slot of slots) {
      if (!slot.win) continue;
      base.windows.push({
        id: slot.id,
        label: windowLabelFromMinutes(slot.win.windowMinutes, slot.fallback),
        used_pct: clampPct(slot.win.usedPercent),
        resets_at: isRealReset(slot.win.resetsAt),
        window_minutes: slot.win.windowMinutes ?? null,
        pace_summary: slot.pace?.summary ?? null,
      });
    }

    for (const extra of u.extraRateWindows ?? []) {
      if (!extra.window || extra.id === "renewal") continue;
      base.windows.push({
        id: extra.id ?? extra.title ?? "extra",
        label: extra.title ?? extra.id ?? "extra",
        used_pct: clampPct(extra.window.usedPercent),
        resets_at: isRealReset(extra.window.resetsAt),
        window_minutes: extra.window.windowMinutes ?? null,
        pace_summary: null,
      });
    }
  }

  if (u.providerCost) {
    const pc = u.providerCost;
    const currency = pc.currencyCode ?? "USD";
    if (typeof pc.balance === "number") {
      base.balance = {
        label: pc.period || "Balance",
        amount: pc.balance,
        currency,
      };
    } else if (typeof pc.used === "number") {
      base.balance = {
        label: pc.period || "Credits",
        amount: pc.used,
        currency,
      };
    }
  }

  return base;
}

async function fetchCodexBarProvider(codexbarBin: string, provider: string): Promise<ProviderLimit | null> {
  const res = await runExec(
    codexbarBin,
    ["usage", "--provider", provider, "--json", "--web-timeout", "10"],
    18000,
  );
  if (!res.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(res.stdout) as CodexBarEntry[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parseCodexBarEntry(parsed[0]);
  } catch {
    return null;
  }
}

interface OpenCodeStatsResult {
  sessions?: number;
  cost?: number;
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { write?: number };
  };
}

async function fetchOpenCodeStats(): Promise<{
  today: TodayStats | null;
  weekCost: number | null;
  monthCost: number | null;
}> {
  const bin = findOpenCodeBin();
  if (!bin) return { today: null, weekCost: null, monthCost: null };

  const d0 = await runExec(bin, ["stats", "--days", "0", "--json"], 10000);

  const parse = (raw: string): OpenCodeStatsResult | null => {
    try {
      return JSON.parse(raw) as OpenCodeStatsResult;
    } catch {
      return null;
    }
  };

  const s0 = d0.ok ? parse(d0.stdout) : null;

  const today: TodayStats | null = s0
    ? {
        in_tokens: (s0.tokens?.input ?? 0) + (s0.tokens?.cache?.write ?? 0),
        out_tokens: (s0.tokens?.output ?? 0) + (s0.tokens?.reasoning ?? 0),
        cost_usd: typeof s0.cost === "number" ? s0.cost : null,
        sessions: s0.sessions ?? 0,
      }
    : null;

  return {
    today,
    weekCost: null,
    monthCost: null,
  };
}

function readAuthSwitcherClaudeAccounts(): ProviderLimit[] {
  const path = join(HOME, ".config/opencode/auth-switcher-state.json");
  if (!existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      currentAccount?: string;
      usage?: Record<
        string,
        {
          session5h?: { utilization?: number; reset?: number; status?: string };
          weekly7d?: { utilization?: number; reset?: number; status?: string };
          weekly7dSonnet?: { utilization?: number; reset?: number; status?: string };
          timestamp?: string;
        }
      >;
    };
    const results: ProviderLimit[] = [];
    const now = Date.now();
    for (const [acct, data] of Object.entries(raw.usage ?? {})) {
      const windows: QuotaWindow[] = [];
      const addWin = (
        id: string,
        label: string,
        mins: number,
        w?: { utilization?: number; reset?: number },
      ) => {
        if (!w || typeof w.utilization !== "number") return;
        const resetMs =
          typeof w.reset === "number" && w.reset > 0
            ? w.reset < 1e12
              ? w.reset * 1000
              : w.reset
            : 0;
        const pct = w.utilization <= 1 ? w.utilization * 100 : w.utilization;
        if (pct === 0 && resetMs <= now) return;
        windows.push({
          id,
          label,
          used_pct: clampPct(pct),
          resets_at: resetMs > now ? new Date(resetMs).toISOString() : null,
          window_minutes: mins,
        });
      };
      addWin("5h", "5h", 300, data.session5h);
      addWin("7d", "7d", 10080, data.weekly7d);
      addWin("7d-sonnet", "7d Sonnet", 10080, data.weekly7dSonnet);
      if (windows.length === 0) continue;
      results.push({
        id: `claude:${acct}`,
        name: `Claude (${acct})`,
        account: acct === raw.currentAccount ? `${acct} (active)` : acct,
        source: "auth-switcher",
        windows,
        updated_at: data.timestamp ?? new Date().toISOString(),
      });
    }
    return results;
  } catch {
    return [];
  }
}

function readClaudeTodayTokens(): TodayStats | null {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), "projects");
  if (!existsSync(root)) return null;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const seen = new Set<string>();
  let inTokens = 0;
  let outTokens = 0;

  try {
    for (const dir of readdirSync(root)) {
      const dirPath = join(root, dir);
      let stat;
      try {
        stat = statSync(dirPath);
      } catch {
        continue;
      }
      if (!stat.isDirectory()) continue;
      for (const file of readdirSync(dirPath)) {
        if (!file.endsWith(".jsonl")) continue;
        const full = join(dirPath, file);
        try {
          if (statSync(full).mtimeMs < midnight) continue;
          const content = readFileSync(full, "utf8");
          for (const line of content.split("\n")) {
            if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
            try {
              const entry = JSON.parse(line) as {
                timestamp?: string;
                requestId?: string;
                message?: {
                  id?: string;
                  usage?: {
                    input_tokens?: number;
                    cache_creation_input_tokens?: number;
                    output_tokens?: number;
                  };
                };
              };
              const usage = entry.message?.usage;
              if (!usage || !entry.timestamp) continue;
              const d = new Date(entry.timestamp);
              const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
              if (day !== todayStr) continue;
              const key = `${entry.message?.id ?? ""}:${entry.requestId ?? ""}`;
              if (seen.has(key)) continue;
              seen.add(key);
              inTokens += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
              outTokens += usage.output_tokens ?? 0;
            } catch {
              // ignore malformed line
            }
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  } catch {
    return null;
  }

  return inTokens > 0 || outTokens > 0
    ? { in_tokens: inTokens, out_tokens: outTokens, cost_usd: null }
    : null;
}

function readPiTodayStats(): TodayStats | null {
  const historyPath = join(HOME, ".pi/agent/run-history.jsonl");
  if (!existsSync(historyPath)) return null;
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let sessions = 0;
  try {
    const content = readFileSync(historyPath, "utf8");
    for (const line of content.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { timestamp?: number | string; ts?: number | string };
        const raw = row.timestamp ?? row.ts;
        const ts = typeof raw === "number" ? (raw < 1e12 ? raw * 1000 : raw) : raw ? Date.parse(raw) : 0;
        if (ts >= midnight) sessions += 1;
      } catch {
        // ignore
      }
    }
  } catch {
    return null;
  }
  return sessions > 0 ? { in_tokens: 0, out_tokens: 0, cost_usd: null, sessions } : null;
}

export async function collectAllLimits(): Promise<LimitsState> {
  const codexbarBin = findCodexBarBin();
  const providers: ProviderLimit[] = [];

  const [agy, ocGo, claude, codex, ocStats] = await Promise.all([
    codexbarBin ? fetchCodexBarProvider(codexbarBin, "antigravity") : Promise.resolve(null),
    codexbarBin ? fetchCodexBarProvider(codexbarBin, "opencodego") : Promise.resolve(null),
    codexbarBin ? fetchCodexBarProvider(codexbarBin, "claude") : Promise.resolve(null),
    codexbarBin ? fetchCodexBarProvider(codexbarBin, "codex") : Promise.resolve(null),
    fetchOpenCodeStats(),
  ]);

  if (agy) {
    providers.push(agy);
  }

  if (ocGo) {
    ocGo.today = ocStats.today;
    ocGo.week_cost_usd = ocStats.weekCost;
    ocGo.month_cost_usd = ocStats.monthCost;
    providers.push(ocGo);
  } else if (ocStats.today || ocStats.weekCost != null || ocStats.monthCost != null) {
    providers.push({
      id: "opencodego",
      name: "OpenCode",
      source: "opencode-stats",
      windows: [],
      today: ocStats.today,
      week_cost_usd: ocStats.weekCost,
      month_cost_usd: ocStats.monthCost,
      updated_at: new Date().toISOString(),
    });
  }

  const claudeToday = readClaudeTodayTokens();
  if (claude) {
    claude.today = claudeToday;
    providers.push(claude);
  }

  const switcherAccounts = readAuthSwitcherClaudeAccounts();
  for (const acct of switcherAccounts) {
    providers.push(acct);
  }

  if (codex && (codex.windows.length > 0 || codex.error)) {
    providers.push(codex);
  }

  const piToday = readPiTodayStats();
  if (piToday) {
    providers.push({
      id: "pi",
      name: "Pi",
      source: "local",
      windows: [],
      today: piToday,
      updated_at: new Date().toISOString(),
    });
  }

  return {
    version: 1,
    updated_at: new Date().toISOString(),
    codexbar_available: codexbarBin !== null,
    providers,
  };
}
