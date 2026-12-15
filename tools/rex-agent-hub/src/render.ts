import {
  type Color,
  drawBox,
  findMatch,
  type Frame,
  inset,
  type Key,
  paint,
  type Rect,
  split,
  text,
  truncate,
} from "tui";
import type { AgentRow, HubState, LimitsState, ProviderLimit, QuotaWindow } from "./types.ts";

export type UIMode = "sidebar" | "modal";
export type ModalTab = "agents" | "limits";

export interface UIModel {
  mode: UIMode;
  waitingOnly: boolean;
  tab: ModalTab;
  expandedLimits: boolean;
  filtering: boolean;
  query: string;
  cursor: number;
  scroll: number;
  limitsScroll: number;
  statusBanner: string;
  state: HubState | null;
  limits: LimitsState | null;
  collapsedTabs: Set<string>;
  rowRects: Array<{ row: AgentRow; yStart: number; yEnd: number }>;
  headerRects: Array<{ tabKey: string; y: number }>;
  tabRects: Array<{ tab: ModalTab; xStart: number; xEnd: number; y: number }>;
  limitsSepY: number | null;
  limitsRect: Rect | null;
}

export interface UIActions {
  onJump: (agent: AgentRow) => void;
  onRefresh: () => void;
  onQuit: () => void;
}

export function createUIModel(mode: UIMode, waitingOnly = false): UIModel {
  return {
    mode,
    waitingOnly,
    tab: "agents",
    expandedLimits: false,
    filtering: false,
    query: "",
    cursor: 0,
    scroll: 0,
    limitsScroll: 0,
    statusBanner: "",
    state: null,
    limits: null,
    collapsedTabs: new Set<string>(),
    rowRects: [],
    headerRects: [],
    tabRects: [],
    limitsSepY: null,
    limitsRect: null,
  };
}

const STATE_BADGE: Record<string, { icon: string; fg: Color }> = {
  blocked: { icon: "●", fg: "#ffb224" },
  error: { icon: "✕", fg: "#ff6166" },
  done: { icon: "✓", fg: "#62c073" },
  working: { icon: "◉", fg: "#52a8ff" },
  idle: { icon: "○", fg: "#8a8f98" },
};

const APP_GLYPH: Record<string, { glyph: string; label: string; fg: Color }> = {
  antigravity: { glyph: "✦", label: "agy", fg: "#79b8ff" },
  opencode: { glyph: "⌬", label: "opencode", fg: "#56d364" },
  "claude-code": { glyph: "✻", label: "claude", fg: "#e09f6d" },
  codex: { glyph: "⬡", label: "codex", fg: "#d2a8ff" },
  pi: { glyph: "π", label: "pi", fg: "#f778ba" },
};

const WAITING_REASON: Record<string, string> = {
  permission: "needs approval",
  question: "has a question",
  auth: "needs login",
};

const STYLE_WAITING_BAR = { fg: "#121212", bg: "#ffb224", bold: true } as const;
const STYLE_WAITING_SEL = { fg: "#121212", bg: "#ff8c00", bold: true } as const;
const STYLE_SELECTED_BAR = { fg: "#121212", bg: "#79b8ff", bold: true } as const;
const STYLE_WAITING_TEXT = { fg: "#ffb224", bold: true } as const;
const STYLE_HEADER = { fg: "#f0f6fc", bold: true } as const;
const STYLE_MUTED = { fg: "#8b949e" } as const;
const STYLE_DETAIL = { fg: "#b1bac4" } as const;
const STYLE_HERE = { fg: "#56d4dd", bold: true } as const;
const STYLE_BORDER = { fg: "#30363d" } as const;
const STYLE_TAB_ACTIVE = { fg: "#121212", bg: "#79b8ff", bold: true } as const;
const STYLE_TAB_IDLE = { fg: "#8b949e" } as const;

export function formatCountdown(
  resetsAt: string | null | undefined,
  nowMs = Date.now(),
  spaced = false,
): string {
  if (!resetsAt) return "";
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return "";
  const diffSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  if (diffSec === 0) return "now";
  if (diffSec >= 86400) {
    const d = Math.floor(diffSec / 86400);
    const h = Math.floor((diffSec % 86400) / 3600);
    if (spaced) {
      return h > 0 && d < 7 ? `${d}d ${h}h` : `${d}d`;
    }
    return h > 0 && d < 3 ? `${d}d${h}h` : `${d}d`;
  }
  if (diffSec >= 3600) {
    const h = Math.floor(diffSec / 3600);
    const m = Math.floor((diffSec % 3600) / 60);
    if (spaced) {
      return m > 0 && h < 24 ? `${h}h ${m}m` : `${h}h`;
    }
    return m > 0 && h < 5 ? `${h}h${m}m` : `${h}h`;
  }
  return `${Math.max(1, Math.floor(diffSec / 60))}m`;
}

export function formatMoney(amount: number, currency = "USD"): string {
  const sym = currency === "USD" ? "$" : `${currency} `;
  return `${sym}${amount.toFixed(2)}`;
}

export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return `${Math.floor(n)}`;
}

function meterColor(pct: number): Color {
  if (pct >= 80) return "#ff6166";
  if (pct >= 50) return "#ffb224";
  return "#62c073";
}

export function filteredAgents(model: UIModel): AgentRow[] {
  const all = model.state?.agents ?? [];
  const base = model.waitingOnly ? all.filter((a) => a.state === "blocked") : all;
  const q = model.query.trim();
  if (!q) return base;
  return base.filter((a) => {
    const hay = `${a.display_name} ${a.app} ${a.session} ${a.cwd} ${a.git?.branch ?? ""} ${a.msg}`;
    return findMatch(hay, q) >= 0;
  });
}

function clampCursor(model: UIModel, count: number): void {
  if (count <= 0) {
    model.cursor = 0;
    model.scroll = 0;
  } else if (model.cursor >= count) {
    model.cursor = count - 1;
  } else if (model.cursor < 0) {
    model.cursor = 0;
  }
}

function drawSeparator(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  label = "",
  rightLabel = "",
): void {
  if (width <= 0) return;
  if (!label && !rightLabel) {
    text(frame, x, y, "─".repeat(width), STYLE_BORDER);
    return;
  }
  const head = label ? `── ${label} ` : "";
  const tail = rightLabel ? ` ${rightLabel} ─` : "";
  const middleLen = Math.max(0, width - head.length - tail.length);
  const full = head + "─".repeat(middleLen) + tail;
  text(frame, x, y, truncate(full, width), STYLE_MUTED);
}

function formatGitCompact(row: AgentRow): string {
  if (!row.git) return "";
  const parts: string[] = [];
  if (row.git.changed > 0) parts.push(`●${row.git.changed}`);
  if (row.git.ahead > 0) parts.push(`↑${row.git.ahead}`);
  if (row.git.behind > 0) parts.push(`↓${row.git.behind}`);
  if (parts.length === 0) parts.push("✓");
  return `⎇ ${row.git.branch} ${parts.join(" ")}`;
}

function detailLineFor(row: AgentRow): { text: string; isWaiting: boolean } {
  if (row.state === "blocked") {
    const label = WAITING_REASON[row.kind] ?? "needs input";
    const full = row.msg ? `${label}: ${row.msg}` : label;
    return { text: full, isWaiting: true };
  }
  if (row.msg) {
    return { text: row.msg, isWaiting: false };
  }
  const git = formatGitCompact(row);
  if (git) {
    return { text: git, isWaiting: false };
  }
  return { text: row.cwd || row.session, isWaiting: false };
}

function primaryProvidersForSidebar(limits: LimitsState | null, expanded: boolean): ProviderLimit[] {
  const all = limits?.providers ?? [];
  if (expanded) return all;
  const hasAuthSwitcher = all.some((p) => p.id.startsWith("claude:"));
  return all.filter((p) => {
    if (p.error) return false;
    if (hasAuthSwitcher && p.id === "claude") return false;
    return true;
  });
}

function isScopedSubWindow(win: QuotaWindow): boolean {
  const low = `${win.id} ${win.label}`.toLowerCase();
  return low.includes("fable") || low.includes("sonnet") || low.includes("opus");
}

function compactWindowRows(provider: ProviderLimit, expanded: boolean): QuotaWindow[] {
  if (expanded) return provider.windows;
  if (provider.id === "antigravity") {
    return provider.windows.filter((w) => w.used_pct > 0 || w.label.includes("Gemini")).slice(0, 4);
  }
  const filtered = provider.windows.filter((w) => !isScopedSubWindow(w) || w.used_pct > 0);
  return (filtered.length > 0 ? filtered : provider.windows).slice(0, 4);
}

function formatWindowLabel(win: QuotaWindow, compact: boolean): string {
  const raw = win.label.trim();
  const low = raw.toLowerCase();
  if (compact) {
    if (low === "gemini 5h") return "Gem 5h";
    if (low === "gemini 7d") return "Gem 7d";
    if (low.includes("fable")) return "Fable";
    if (low.includes("sonnet")) return "Sonnet";
    if (low === "5h session") return "5h";
    if (low === "7d weekly") return "7d";
    if (low === "30d monthly") return "30d";
    return raw;
  }
  if (low === "5h") return "5h session";
  if (low === "7d") return "7d weekly";
  if (low === "30d") return "30d monthly";
  if (low === "fable only" || low === "7d fable") return "7d fable";
  if (low === "7d sonnet") return "7d sonnet";
  return raw;
}

function drawBlockBar(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  usedPct: number,
  rejected: boolean,
): void {
  if (width <= 0) return;
  const clamped = Math.max(0, Math.min(100, usedPct));
  let filled = Math.round((clamped / 100) * width);
  if (usedPct > 0 && filled === 0) filled = 1;
  const empty = Math.max(0, width - filled);
  const fg: Color = rejected || usedPct >= 100 ? "#ff6166" : meterColor(usedPct);
  if (filled > 0) {
    text(frame, x, y, "█".repeat(filled), { fg });
  }
  if (empty > 0) {
    text(frame, x + filled, y, "░".repeat(empty), { fg: "#30363d" });
  }
}

function drawQuotaRow(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  win: QuotaWindow,
  nowMs: number,
  compact: boolean,
): void {
  const rejected = win.status === "rejected" || win.used_pct >= 100;
  const pctStyle =
    rejected || win.used_pct >= 80
      ? { fg: "#ff6166" as Color, bold: true }
      : win.used_pct <= 0
        ? STYLE_MUTED
        : { fg: meterColor(win.used_pct) };

  const displayLabel = formatWindowLabel(win, compact);

  if (!compact && width >= 58) {
    // Wide ocauth-style layout: fixed 30-block bar, decimal pct, "resets in ..."
    const labelW = 12;
    const barW = width >= 68 ? 30 : Math.max(14, width - 38);
    const pctStr = `${win.used_pct.toFixed(1).padStart(5, " ")}%`;
    const cd = formatCountdown(win.resets_at, nowMs, true);
    const lbl = truncate(displayLabel, labelW).padEnd(labelW, " ");

    text(frame, x, y, lbl, STYLE_DETAIL);
    const barX = x + labelW + 1;
    drawBlockBar(frame, barX, y, barW, win.used_pct, rejected);

    const pctX = barX + barW + 1;
    text(frame, pctX, y, pctStr, pctStyle);

    if (cd) {
      const cdX = pctX + pctStr.length + 2;
      const cdAvail = x + width - cdX;
      if (cdAvail > 0) {
        text(frame, cdX, y, truncate(`resets in ${cd}`, cdAvail), STYLE_MUTED);
      }
    }
    return;
  }

  // Sidebar layout: strictly fixed bar width & aligned columns across every row
  const comfortable = width >= 36;
  const labelW = comfortable ? 7 : 6;
  const pctW = 4; // e.g. "  8%", " 90%", "102%"
  const cdGap = comfortable ? 2 : 1;
  const cdW = comfortable ? 6 : 5; // "4h 33m" / "4h33m"
  const barW = Math.min(24, Math.max(6, width - labelW - 1 - 1 - pctW - cdGap - cdW));

  const lbl = truncate(displayLabel, labelW).padEnd(labelW, " ");
  text(frame, x, y, lbl, STYLE_DETAIL);

  const barX = x + labelW + 1;
  drawBlockBar(frame, barX, y, barW, win.used_pct, rejected);

  const pctStr = `${Math.round(win.used_pct).toString().padStart(3, " ")}%`;
  const pctX = barX + barW + 1;
  text(frame, pctX, y, pctStr, pctStyle);

  const cd = formatCountdown(win.resets_at, nowMs, comfortable);
  if (cd) {
    const cdX = pctX + pctStr.length + cdGap;
    const cdAvail = x + width - cdX;
    if (cdAvail > 0) {
      text(frame, cdX, y, truncate(cd, cdAvail), STYLE_MUTED);
    }
  }
}

type LimitsLineItem =
  | { kind: "header"; provider: ProviderLimit }
  | { kind: "window"; win: QuotaWindow }
  | { kind: "ratelimit"; text: string }
  | { kind: "pace"; text: string; warn: boolean }
  | { kind: "meta"; text: string }
  | { kind: "error"; text: string }
  | { kind: "gap" };

function buildLimitsLines(
  limits: LimitsState | null,
  expanded: boolean,
  compact: boolean,
  nowMs: number,
): LimitsLineItem[] {
  const providers = primaryProvidersForSidebar(limits, expanded);
  const lines: LimitsLineItem[] = [];

  for (let pi = 0; pi < providers.length; pi++) {
    const p = providers[pi];
    if (pi > 0) {
      lines.push({ kind: "gap" });
      lines.push({ kind: "gap" });
    }
    lines.push({ kind: "header", provider: p });
    if (p.error) {
      lines.push({ kind: "error", text: p.error });
    } else {
      for (const w of compactWindowRows(p, expanded)) {
        lines.push({ kind: "window", win: w });
        if (!compact && w.pace_summary) {
          lines.push({
            kind: "pace",
            text: w.pace_summary,
            warn: w.pace_summary.toLowerCase().includes("deficit"),
          });
        }
      }
      if (p.rate_limited && (!compact || expanded)) {
        const cd = formatCountdown(p.rate_limited.resets_at, nowMs, true);
        const msg = cd
          ? `Rate limited (${p.rate_limited.window}) — resets in ${cd}`
          : `Rate limited (${p.rate_limited.window})`;
        lines.push({ kind: "ratelimit", text: msg });
      }
      if (p.today && (p.today.cost_usd != null || p.today.in_tokens > 0 || p.today.out_tokens > 0)) {
        const parts: string[] = [];
        if (p.today.cost_usd != null) parts.push(`today ${formatMoney(p.today.cost_usd)}`);
        if (p.today.in_tokens > 0 || p.today.out_tokens > 0) {
          parts.push(`${formatTokens(p.today.in_tokens)} in / ${formatTokens(p.today.out_tokens)} out`);
        }
        lines.push({ kind: "meta", text: parts.join(" · ") });
      }
    }
  }

  return lines;
}

function renderLimitsBlock(
  frame: Frame,
  rect: Rect,
  limits: LimitsState | null,
  expanded: boolean,
  scroll: number,
  compact: boolean,
  precomputedLines?: LimitsLineItem[],
): { totalLines: number; offset: number; visibleRows: number } {
  if (rect.rows <= 0 || rect.columns <= 4) {
    return { totalLines: 0, offset: 0, visibleRows: 0 };
  }
  const nowMs = Date.now();
  const lines = precomputedLines ?? buildLimitsLines(limits, expanded, compact, nowMs);

  if (lines.length === 0) {
    text(frame, rect.x, rect.y, limits ? "No quota data yet" : "Loading quotas…", STYLE_MUTED);
    return { totalLines: 0, offset: 0, visibleRows: 0 };
  }

  const maxScroll = Math.max(0, lines.length - rect.rows);
  const offset = Math.max(0, Math.min(scroll, maxScroll));
  const rowIndent = compact && rect.columns < 36 ? 1 : 2;

  for (let i = 0; i < rect.rows; i++) {
    const item = lines[offset + i];
    if (!item) break;
    const y = rect.y + i;
    if (item.kind === "gap") continue;

    if (item.kind === "header") {
      const p = item.provider;
      const appKey = p.id === "opencodego" ? "opencode" : p.id.startsWith("claude") ? "claude-code" : p.id;
      const badge: { glyph: string; label: string; fg: Color } = APP_GLYPH[appKey] ?? {
        glyph: "•",
        label: p.id,
        fg: "#f0f6fc",
      };
      let cx = text(frame, rect.x, y, `${badge.glyph} `, { fg: badge.fg, bold: true });

      // Right-aligned badge (rate limit or balance)
      let rightText = "";
      let rightStyle: { fg: Color; bold?: boolean } = { fg: "#56d4dd", bold: true };
      if (p.rate_limited) {
        rightText = `LIMIT ${p.rate_limited.window}`;
        rightStyle = { fg: "#ff6166", bold: true };
      } else if (p.balance) {
        let lbl = p.balance.label.replace(/ balance/i, "");
        if (compact) lbl = lbl.replace(/Extra usage/i, "Extra");
        rightText = `${lbl} ${formatMoney(p.balance.amount, p.balance.currency)}`;
      }

      const activeTag = p.active ? " [ACTIVE]" : "";
      const rightReserve = rightText ? rightText.length + 1 : 0;
      const titleBudget = Math.max(4, rect.x + rect.columns - cx - rightReserve - activeTag.length);
      const titleText = !compact && p.plan ? `${p.name} (${p.plan})` : p.name;
      cx = text(frame, cx, y, truncate(titleText, titleBudget), STYLE_HEADER);

      if (activeTag && cx + activeTag.length <= rect.x + rect.columns - rightReserve) {
        cx = text(frame, cx, y, activeTag, { fg: "#62c073", bold: true });
      }

      if (rightText) {
        const rightX = Math.max(cx + 1, rect.x + rect.columns - rightText.length);
        if (rightX < rect.x + rect.columns) {
          text(frame, rightX, y, truncate(rightText, rect.x + rect.columns - rightX), rightStyle);
        }
      }
    } else if (item.kind === "window") {
      drawQuotaRow(frame, rect.x + rowIndent, y, rect.columns - rowIndent, item.win, nowMs, compact);
    } else if (item.kind === "ratelimit") {
      text(frame, rect.x + rowIndent, y, truncate(`! ${item.text}`, rect.columns - rowIndent), {
        fg: "#ff6166",
      });
    } else if (item.kind === "pace") {
      text(
        frame,
        rect.x + rowIndent + 1,
        y,
        truncate(item.text, rect.columns - rowIndent - 1),
        item.warn ? STYLE_WAITING_TEXT : STYLE_MUTED,
      );
    } else if (item.kind === "meta") {
      text(frame, rect.x + rowIndent, y, truncate(item.text, rect.columns - rowIndent), STYLE_MUTED);
    } else if (item.kind === "error") {
      text(frame, rect.x + rowIndent, y, truncate(`! ${item.text}`, rect.columns - rowIndent), {
        fg: "#ff6166",
      });
    }
  }

  return { totalLines: lines.length, offset, visibleRows: Math.min(rect.rows, lines.length - offset) };
}

export function tabKeyFor(row: AgentRow): string {
  return `${row.server ?? ""}:${row.session_id}:${row.window_id}`;
}

function folderBasename(cwd: string): string {
  const trimmed = (cwd || "").replace(/\/+$/, "");
  if (!trimmed || trimmed === "~") return "";
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || "";
}

function panePosOrder(pos: string): number {
  if (pos === "left" || pos === "top") return 0;
  if (pos === "right" || pos === "bottom") return 1;
  if (pos.startsWith("#")) {
    const n = parseInt(pos.slice(1), 10);
    if (Number.isFinite(n)) return n;
  }
  return 99;
}

export type SidebarLine =
  | { kind: "session"; label: string }
  | {
      kind: "tab";
      tabKey: string;
      title: string;
      gitText: string;
      collapsed: boolean;
      paneCount: number;
      waitingCount: number;
    }
  | {
      kind: "agent";
      row: AgentRow;
      visibleIndex: number;
      labelText: string;
    }
  | {
      kind: "detail";
      row: AgentRow;
      text: string;
      isWaiting: boolean;
    };

export function buildSidebarTree(
  agents: AgentRow[],
  collapsedTabs: Set<string>,
): { lines: SidebarLine[]; visibleAgents: AgentRow[]; agentLineIndices: number[] } {
  interface TabGroup {
    tabKey: string;
    windowId: string;
    windowIndex: number;
    windowLabel: string;
    panes: AgentRow[];
    hasWaiting: boolean;
  }
  interface SessionGroup {
    sessionKey: string;
    server: string | null;
    sessionLabel: string;
    tabs: Map<string, TabGroup>;
    hasWaiting: boolean;
  }

  const sessionMap = new Map<string, SessionGroup>();
  for (const row of agents) {
    const sessionKey = `${row.server ?? ""}:${row.session_id}`;
    let sg = sessionMap.get(sessionKey);
    if (!sg) {
      sg = {
        sessionKey,
        server: row.server,
        sessionLabel: row.session || row.session_id,
        tabs: new Map<string, TabGroup>(),
        hasWaiting: false,
      };
      sessionMap.set(sessionKey, sg);
    }
    if (row.state === "blocked") sg.hasWaiting = true;

    const tk = tabKeyFor(row);
    let tg = sg.tabs.get(tk);
    if (!tg) {
      tg = {
        tabKey: tk,
        windowId: row.window_id,
        windowIndex: row.window_index || 1,
        windowLabel: row.window_label || "",
        panes: [],
        hasWaiting: false,
      };
      sg.tabs.set(tk, tg);
    }
    if (row.state === "blocked") tg.hasWaiting = true;
    tg.panes.push(row);
  }

  const sessions = [...sessionMap.values()].sort((a, b) => {
    if (a.hasWaiting !== b.hasWaiting) return a.hasWaiting ? -1 : 1;
    if ((a.server == null) !== (b.server == null)) return a.server == null ? -1 : 1;
    return a.sessionLabel.localeCompare(b.sessionLabel);
  });

  const showSessionHeaders = sessions.length > 1 || sessions.some((s) => s.server != null);
  const lines: SidebarLine[] = [];
  const visibleAgents: AgentRow[] = [];
  const agentLineIndices: number[] = [];

  for (const sg of sessions) {
    if (showSessionHeaders) {
      const label = sg.server ? `⇄ ${sg.server} · ${sg.sessionLabel}` : sg.sessionLabel;
      lines.push({ kind: "session", label });
    }

    const tabs = [...sg.tabs.values()].sort((a, b) => {
      if (a.hasWaiting !== b.hasWaiting) return a.hasWaiting ? -1 : 1;
      if (a.windowIndex !== b.windowIndex) return a.windowIndex - b.windowIndex;
      return a.windowId.localeCompare(b.windowId);
    });

    for (const tg of tabs) {
      tg.panes.sort((a, b) => {
        const pa = panePosOrder(a.pane_position);
        const pb = panePosOrder(b.pane_position);
        if (pa !== pb) return pa - pb;
        return a.block_id.localeCompare(b.block_id);
      });

      // Deduplicate git status if all panes in this tab share the same repo state
      const firstGit = tg.panes[0]?.git ?? null;
      let sharedGitText = "";
      if (firstGit) {
        const allSameGit = tg.panes.every(
          (p) =>
            p.git !== null &&
            p.git.branch === firstGit.branch &&
            p.git.changed === firstGit.changed &&
            p.git.ahead === firstGit.ahead &&
            p.git.behind === firstGit.behind,
        );
        if (allSameGit) {
          sharedGitText = formatGitCompact(tg.panes[0]);
        }
      }

      // Compute tab title
      const hasCustomTabLabel =
        tg.windowLabel.length > 0 && !/^Window [0-9a-f]+$/i.test(tg.windowLabel);
      const folders = new Set(tg.panes.map((p) => folderBasename(p.cwd)).filter((f) => f.length > 0));
      const commonFolder = folders.size === 1 ? [...folders][0] : "";
      const tabTitle = hasCustomTabLabel
        ? tg.windowLabel
        : commonFolder
          ? `Tab ${tg.windowIndex} · ${commonFolder}`
          : `Tab ${tg.windowIndex}`;

      const collapsed = collapsedTabs.has(tg.tabKey);
      const waitingCount = tg.panes.filter((p) => p.state === "blocked").length;

      lines.push({
        kind: "tab",
        tabKey: tg.tabKey,
        title: tabTitle,
        gitText: sharedGitText,
        collapsed,
        paneCount: tg.panes.length,
        waitingCount,
      });

      if (collapsed) continue;

      for (const row of tg.panes) {
        const visibleIndex = visibleAgents.length;
        visibleAgents.push(row);
        agentLineIndices.push(lines.length);

        const appMeta = APP_GLYPH[row.app] ?? { glyph: "?", label: row.app, fg: "#f0f6fc" as Color };
        let labelText: string;
        if (row.has_custom_title) {
          labelText = row.display_name;
        } else if (row.pane_position) {
          labelText = `${appMeta.label} (${row.pane_position})`;
        } else {
          labelText = appMeta.label;
        }

        lines.push({
          kind: "agent",
          row,
          visibleIndex,
          labelText,
        });

        // Second detail line only when waiting, has a status msg, or has a distinct repo from tab header
        if (row.state === "blocked") {
          const reason = WAITING_REASON[row.kind] ?? "needs input";
          lines.push({
            kind: "detail",
            row,
            text: row.msg ? `${reason}: ${row.msg}` : reason,
            isWaiting: true,
          });
        } else if (row.msg) {
          lines.push({
            kind: "detail",
            row,
            text: row.msg,
            isWaiting: false,
          });
        } else if (!sharedGitText && row.git) {
          lines.push({
            kind: "detail",
            row,
            text: formatGitCompact(row),
            isWaiting: false,
          });
        }
      }
    }
  }

  return { lines, visibleAgents, agentLineIndices };
}

function activeAgents(model: UIModel): AgentRow[] {
  if (model.mode === "sidebar") {
    return buildSidebarTree(model.state?.agents ?? [], model.collapsedTabs).visibleAgents;
  }
  return filteredAgents(model);
}

function renderSidebarView(frame: Frame, model: UIModel): void {
  model.rowRects = [];
  model.headerRects = [];
  model.tabRects = [];
  model.limitsSepY = null;
  model.limitsRect = null;

  const area = inset(frame.rect, [0, 1]);
  const allAgents = model.state?.agents ?? [];
  const tree = buildSidebarTree(allAgents, model.collapsedTabs);
  clampCursor(model, tree.visibleAgents.length);

  const nowMs = Date.now();
  const limitsLines = buildLimitsLines(model.limits, model.expandedLimits, true, nowMs);
  const bodyRows = Math.max(6, area.rows - 4);
  const agentsNeeded = Math.max(3, tree.lines.length);
  const limitsNeeded = Math.max(3, limitsLines.length);

  let limitsRows: number;
  if (model.expandedLimits) {
    const minAgents = Math.min(agentsNeeded, Math.max(4, Math.floor(bodyRows * 0.35)));
    const target = Math.max(10, Math.floor(bodyRows * 0.62));
    limitsRows = Math.min(Math.max(target, bodyRows - minAgents), bodyRows - minAgents);
    limitsRows = Math.min(limitsNeeded, limitsRows);
    limitsRows = Math.max(6, Math.min(limitsRows, bodyRows - 3));
  } else {
    const baseLimits = Math.min(limitsNeeded, Math.max(6, Math.floor(bodyRows * 0.44)));
    const spareForLimits = Math.max(0, bodyRows - (agentsNeeded + 1));
    limitsRows = Math.min(limitsNeeded, Math.max(baseLimits, spareForLimits));
    const maxLimits = Math.max(6, bodyRows - Math.min(agentsNeeded, Math.max(4, Math.floor(bodyRows * 0.45))));
    limitsRows = Math.max(3, Math.min(limitsRows, maxLimits));
  }

  const [headerRect, listRect, sepRect, limitsRect, footerRect] = split(
    area,
    "rows",
    [2, -1, 1, limitsRows, 1],
  );
  model.limitsSepY = sepRect.y;
  model.limitsRect = limitsRect;

  // Header
  const waitingCount = allAgents.filter((a) => a.state === "blocked").length;
  if (waitingCount > 0) {
    const badge = ` ● ${waitingCount} waiting `;
    paint(frame, { x: headerRect.x, y: headerRect.y, columns: Math.min(badge.length, headerRect.columns), rows: 1 }, STYLE_WAITING_BAR);
    text(frame, headerRect.x, headerRect.y, truncate(badge, headerRect.columns), STYLE_WAITING_BAR);
  } else {
    const countLabel = `◆ AGENTS (${allAgents.length})`;
    text(frame, headerRect.x, headerRect.y, truncate(countLabel, headerRect.columns), STYLE_HEADER);
  }

  if (model.statusBanner) {
    text(frame, headerRect.x, headerRect.y + 1, truncate(model.statusBanner, headerRect.columns), STYLE_HERE);
  } else {
    drawSeparator(frame, headerRect.x, headerRect.y + 1, headerRect.columns);
  }

  // Tab-grouped Agent Tree
  if (!model.state) {
    text(frame, listRect.x, listRect.y, "Loading Rex agents…", STYLE_MUTED);
  } else if (allAgents.length === 0) {
    text(frame, listRect.x, listRect.y, "No active agents", STYLE_MUTED);
    text(frame, listRect.x, listRect.y + 1, "agy · oc · claude · codex · pi", STYLE_BORDER);
  } else {
    const totalLines = tree.lines.length;
    const selectedLine = tree.agentLineIndices[model.cursor] ?? 0;
    const maxScroll = Math.max(0, totalLines - listRect.rows);
    if (selectedLine < model.scroll) {
      model.scroll = Math.max(0, selectedLine - 1);
    } else if (selectedLine >= model.scroll + listRect.rows) {
      model.scroll = Math.min(maxScroll, selectedLine - listRect.rows + 2);
    }
    model.scroll = Math.max(0, Math.min(model.scroll, maxScroll));

    for (let i = 0; i < listRect.rows; i++) {
      const line = tree.lines[model.scroll + i];
      if (!line) break;
      const y = listRect.y + i;

      if (line.kind === "session") {
        drawSeparator(frame, listRect.x, y, listRect.columns, line.label);
      } else if (line.kind === "tab") {
        const caret = line.collapsed ? "▸" : "▾";
        const rightText = line.collapsed
          ? line.waitingCount > 0
            ? `●${line.waitingCount} (${line.paneCount})`
            : `(${line.paneCount})`
          : line.gitText;
        const leftBudget = rightText
          ? Math.max(8, listRect.columns - rightText.length - 2)
          : listRect.columns;
        const leftText = `${caret} ${line.title}`;
        text(frame, listRect.x, y, truncate(leftText, leftBudget), { fg: "#c9d1d9", bold: true });
        if (rightText) {
          const rx = Math.max(
            listRect.x + Math.min(leftText.length, leftBudget) + 1,
            listRect.x + listRect.columns - rightText.length,
          );
          if (rx < listRect.x + listRect.columns) {
            text(
              frame,
              rx,
              y,
              truncate(rightText, listRect.x + listRect.columns - rx),
              line.collapsed && line.waitingCount > 0 ? STYLE_WAITING_TEXT : STYLE_MUTED,
            );
          }
        }
        model.headerRects.push({ tabKey: line.tabKey, y });
      } else if (line.kind === "agent") {
        const row = line.row;
        const idx = line.visibleIndex;
        const selected = idx === model.cursor;
        const waiting = row.state === "blocked";
        const keyChar = row.focused ? "▶" : idx < 9 ? String(idx + 1) : " ";
        const st = STATE_BADGE[row.state] ?? STATE_BADGE.idle;
        const app: { glyph: string; label: string; fg: Color } = APP_GLYPH[row.app] ?? {
          glyph: "?",
          label: row.app,
          fg: "#f0f6fc",
        };
        const indentX = listRect.x + 2;
        const availW = Math.max(0, listRect.columns - 2);

        if (waiting || selected) {
          const barStyle = waiting ? (selected ? STYLE_WAITING_SEL : STYLE_WAITING_BAR) : STYLE_SELECTED_BAR;
          paint(frame, { x: indentX, y, columns: availW, rows: 1 }, barStyle);
          const full = `${keyChar} ${st.icon} ${app.glyph} ${line.labelText}`;
          text(frame, indentX, y, truncate(full, availW), barStyle);
        } else {
          let cx = text(frame, indentX, y, `${keyChar} `, row.focused ? STYLE_HERE : STYLE_MUTED);
          cx = text(frame, cx, y, `${st.icon} `, { fg: st.fg, bold: true });
          cx = text(frame, cx, y, `${app.glyph} `, { fg: app.fg });
          text(
            frame,
            cx,
            y,
            truncate(line.labelText, Math.max(0, indentX + availW - cx)),
            row.has_custom_title ? STYLE_HEADER : { fg: app.fg, bold: true },
          );
        }
        model.rowRects.push({ row, yStart: y, yEnd: y });
      } else if (line.kind === "detail") {
        text(
          frame,
          listRect.x + 6,
          y,
          truncate(line.text, Math.max(0, listRect.columns - 6)),
          line.isWaiting ? STYLE_WAITING_TEXT : STYLE_DETAIL,
        );
        // Extend previous rowRect to include detail line for easy clicking
        const prev = model.rowRects[model.rowRects.length - 1];
        if (prev && prev.row.block_id === line.row.block_id) {
          prev.yEnd = y;
        }
      }
    }
  }

  // Limits Divider + Section
  const rendered = renderLimitsBlock(
    frame,
    limitsRect,
    model.limits,
    model.expandedLimits,
    model.limitsScroll,
    true,
    limitsLines,
  );
  model.limitsScroll = rendered.offset;
  const scrollHint =
    rendered.totalLines > limitsRect.rows
      ? `${rendered.offset + 1}-${rendered.offset + rendered.visibleRows}/${rendered.totalLines} ↕`
      : "";
  drawSeparator(
    frame,
    sepRect.x,
    sepRect.y,
    sepRect.columns,
    model.expandedLimits ? "limits (all)" : "limits",
    scrollHint,
  );

  // Footer
  const hint = "1-9 jump · c fold · l limits · q";
  text(frame, footerRect.x, footerRect.y, truncate(hint, footerRect.columns), STYLE_MUTED);
}

function renderModalView(frame: Frame, model: UIModel): void {
  model.rowRects = [];
  model.tabRects = [];
  model.limitsSepY = null;
  model.limitsRect = null;

  const inner = drawBox(frame.cells, frame.rect, {
    border: "rounded",
    title: model.waitingOnly ? " Waiting Agents " : " Rex Agent Hub ",
  });
  const area = inset(inner, [0, 1]);
  const [topBar, bodyRect, footerRect] = split(area, "rows", [2, -1, 1]);

  // Top bar: tabs + waiting badge
  const tabs: Array<{ id: ModalTab; label: string }> = [
    { id: "agents", label: ` Agents (${filteredAgents(model).length}) ` },
    { id: "limits", label: ` Limits (${model.limits?.providers.length ?? 0}) ` },
  ];

  let tx = topBar.x;
  for (const t of tabs) {
    const active = model.tab === t.id;
    const style = active ? STYLE_TAB_ACTIVE : STYLE_TAB_IDLE;
    if (active) {
      paint(frame, { x: tx, y: topBar.y, columns: t.label.length, rows: 1 }, style);
    }
    text(frame, tx, topBar.y, t.label, style);
    model.tabRects.push({ tab: t.id, xStart: tx, xEnd: tx + t.label.length - 1, y: topBar.y });
    tx += t.label.length + 2;
  }

  const waitingCount = (model.state?.agents ?? []).filter((a) => a.state === "blocked").length;
  if (waitingCount > 0) {
    const badge = ` ● ${waitingCount} waiting `;
    const bx = Math.max(tx + 1, topBar.x + topBar.columns - badge.length);
    paint(frame, { x: bx, y: topBar.y, columns: badge.length, rows: 1 }, STYLE_WAITING_BAR);
    text(frame, bx, topBar.y, badge, STYLE_WAITING_BAR);
  }
  drawSeparator(frame, topBar.x, topBar.y + 1, topBar.columns);

  if (model.tab === "agents") {
    const [searchRect, listRect, miniLimitsSep, miniLimitsRect] = split(
      bodyRect,
      "rows",
      [2, -1, 1, Math.min(5, Math.max(3, Math.floor(bodyRect.rows * 0.22)))],
    );

    // Search bar
    const prefix = model.filtering ? "/ " : "Filter (/): ";
    const sx = text(frame, searchRect.x, searchRect.y, prefix, model.filtering ? STYLE_HERE : STYLE_MUTED);
    const displayQuery = model.query || (model.filtering ? "" : "type / to filter agents…");
    text(frame, sx, searchRect.y, truncate(displayQuery, Math.max(0, searchRect.x + searchRect.columns - sx)), model.query ? STYLE_HEADER : STYLE_MUTED);
    if (model.filtering) {
      frame.cursor = { x: Math.min(searchRect.x + searchRect.columns - 1, sx + model.query.length), y: searchRect.y };
    }

    const rows = filteredAgents(model);
    clampCursor(model, rows.length);

    if (!model.state) {
      text(frame, listRect.x, listRect.y, "Loading Rex agents…", STYLE_MUTED);
    } else if (rows.length === 0) {
      text(
        frame,
        listRect.x,
        listRect.y,
        model.waitingOnly ? "No agents are waiting on you." : "No matching agents found.",
        STYLE_MUTED,
      );
    } else {
      const rowHeight = 2;
      const visibleSlots = Math.max(1, Math.floor(listRect.rows / rowHeight));
      if (model.cursor < model.scroll) model.scroll = model.cursor;
      if (model.cursor >= model.scroll + visibleSlots) model.scroll = model.cursor - visibleSlots + 1;

      for (let slot = 0; slot < visibleSlots; slot++) {
        const idx = model.scroll + slot;
        const row = rows[idx];
        if (!row) break;
        const y = listRect.y + slot * rowHeight;
        const selected = idx === model.cursor;
        const waiting = row.state === "blocked";
        const keyChar = row.focused ? "▶" : idx < 9 ? String(idx + 1) : " ";
        const st = STATE_BADGE[row.state] ?? STATE_BADGE.idle;
        const app: { glyph: string; label: string; fg: Color } = APP_GLYPH[row.app] ?? {
        glyph: "?",
        label: row.app,
        fg: "#f0f6fc",
      };

        const tabTag = row.window_index ? `Tab ${row.window_index}` : row.session;
        const posSuffix = row.pane_position ? ` (${row.pane_position})` : "";
        const rightInfo = `${tabTag}${row.git ? ` · ⎇ ${row.git.branch}` : ""}`;

        if (waiting || selected) {
          const barStyle = waiting ? (selected ? STYLE_WAITING_SEL : STYLE_WAITING_BAR) : STYLE_SELECTED_BAR;
          paint(frame, { x: listRect.x, y, columns: listRect.columns, rows: 1 }, barStyle);
          const left = `${keyChar} ${st.icon} ${app.glyph} [${app.label}${posSuffix}] ${row.display_name}`;
          const maxLeft = Math.max(10, listRect.columns - rightInfo.length - 2);
          text(frame, listRect.x, y, truncate(left, maxLeft), barStyle);
          const rx = listRect.x + listRect.columns - Math.min(rightInfo.length, Math.floor(listRect.columns / 2));
          text(frame, rx, y, truncate(rightInfo, listRect.x + listRect.columns - rx), barStyle);
        } else {
          let cx = text(frame, listRect.x, y, `${keyChar} `, row.focused ? STYLE_HERE : STYLE_MUTED);
          cx = text(frame, cx, y, `${st.icon} `, { fg: st.fg, bold: true });
          cx = text(frame, cx, y, `${app.glyph} `, { fg: app.fg });
          cx = text(frame, cx, y, `[${app.label}] `, STYLE_MUTED);
          const maxName = Math.max(8, listRect.x + listRect.columns - cx - rightInfo.length - 2);
          text(frame, cx, y, truncate(row.display_name, maxName), STYLE_HEADER);
          const rx = listRect.x + listRect.columns - Math.min(rightInfo.length, Math.floor(listRect.columns / 2));
          if (rx > cx + 4) {
            text(frame, rx, y, truncate(rightInfo, listRect.x + listRect.columns - rx), STYLE_MUTED);
          }
        }

        const detail = detailLineFor(row);
        const subline = row.cwd && !detail.text.includes(row.cwd) ? `${detail.text}  (${row.cwd})` : detail.text;
        text(
          frame,
          listRect.x + 4,
          y + 1,
          truncate(subline, Math.max(0, listRect.columns - 4)),
          detail.isWaiting ? STYLE_WAITING_TEXT : STYLE_DETAIL,
        );

        model.rowRects.push({ row, yStart: y, yEnd: y + 1 });
      }
    }

    drawSeparator(frame, miniLimitsSep.x, miniLimitsSep.y, miniLimitsSep.columns, "quotas (Tab for full)");
    renderLimitsBlock(frame, miniLimitsRect, model.limits, false, 0, false);
  } else {
    const rendered = renderLimitsBlock(frame, bodyRect, model.limits, true, model.limitsScroll, false);
    model.limitsScroll = rendered.offset;
  }

  // Footer
  const footerHint =
    model.tab === "agents"
      ? "1-9 / Enter jump · ↑↓/jk move · / filter · Tab limits · r refresh · Esc close"
      : "↑↓/jk scroll · Tab agents · r refresh quotas · Esc close";
  text(frame, footerRect.x, footerRect.y, truncate(footerHint, footerRect.columns), STYLE_MUTED);
}

export function renderHub(frame: Frame, model: UIModel): void {
  if (model.mode === "sidebar") {
    renderSidebarView(frame, model);
  } else {
    renderModalView(frame, model);
  }
}

export function handleHubKey(key: Key, model: UIModel, actions: UIActions): boolean {
  // Mouse handling
  if (key.name === "mouse" && key.mouse) {
    const m = key.mouse;
    const overLimits =
      model.mode === "sidebar" && model.limitsRect !== null && m.y >= model.limitsRect.y;
    if (m.action === "scroll-up") {
      if (model.tab === "limits" || overLimits) {
        model.limitsScroll = Math.max(0, model.limitsScroll - 2);
      } else {
        model.cursor = Math.max(0, model.cursor - 1);
      }
      return true;
    }
    if (m.action === "scroll-down") {
      if (model.tab === "limits" || overLimits) {
        model.limitsScroll += 2;
      } else {
        const rows = activeAgents(model);
        model.cursor = Math.min(Math.max(0, rows.length - 1), model.cursor + 1);
      }
      return true;
    }
    if (m.action === "press" && m.button === "left") {
      if (model.mode === "sidebar" && model.limitsSepY !== null && m.y === model.limitsSepY) {
        model.expandedLimits = !model.expandedLimits;
        model.limitsScroll = 0;
        return true;
      }
      for (const hr of model.headerRects) {
        if (m.y === hr.y) {
          if (model.collapsedTabs.has(hr.tabKey)) {
            model.collapsedTabs.delete(hr.tabKey);
          } else {
            model.collapsedTabs.add(hr.tabKey);
          }
          clampCursor(model, activeAgents(model).length);
          return true;
        }
      }
      for (const tr of model.tabRects) {
        if (m.y === tr.y && m.x >= tr.xStart && m.x <= tr.xEnd) {
          model.tab = tr.tab;
          model.filtering = false;
          return true;
        }
      }
      for (let i = 0; i < model.rowRects.length; i++) {
        const rr = model.rowRects[i];
        if (m.y >= rr.yStart && m.y <= rr.yEnd) {
          const rows = activeAgents(model);
          const idx = rows.findIndex((r) => r.block_id === rr.row.block_id);
          if (idx >= 0) model.cursor = idx;
          actions.onJump(rr.row);
          return true;
        }
      }
    }
    return false;
  }

  // Filter typing mode in modal
  if (model.mode === "modal" && model.filtering) {
    if (key.name === "escape") {
      if (model.query) {
        model.query = "";
      } else {
        model.filtering = false;
      }
      model.cursor = 0;
      return true;
    }
    if (key.name === "enter") {
      model.filtering = false;
      const rows = filteredAgents(model);
      if (rows[model.cursor]) {
        actions.onJump(rows[model.cursor]);
      }
      return true;
    }
    if (key.name === "backspace") {
      model.query = model.query.slice(0, -1);
      model.cursor = 0;
      return true;
    }
    if (key.name === "up") {
      model.cursor = Math.max(0, model.cursor - 1);
      return true;
    }
    if (key.name === "down") {
      const rows = filteredAgents(model);
      model.cursor = Math.min(Math.max(0, rows.length - 1), model.cursor + 1);
      return true;
    }
    if (key.name === "char" && !key.ctrl && !key.alt && key.text) {
      model.query += key.text;
      model.cursor = 0;
      return true;
    }
    return false;
  }

  // Global keys
  if (key.name === "escape") {
    if (model.mode === "modal") {
      if (model.query) {
        model.query = "";
        model.cursor = 0;
        return true;
      }
      actions.onQuit();
      return true;
    }
    return false;
  }

  if (key.name === "tab" && model.mode === "modal") {
    model.tab = model.tab === "agents" ? "limits" : "agents";
    model.limitsScroll = 0;
    return true;
  }

  if (key.name === "char" && !key.ctrl && !key.alt) {
    if (key.text === "q") {
      actions.onQuit();
      return true;
    }
    if (key.text === "r") {
      model.statusBanner = "Refreshing…";
      actions.onRefresh();
      return true;
    }
    if (key.text === "/" && model.mode === "modal" && model.tab === "agents") {
      model.filtering = true;
      return true;
    }
    if (key.text === "l" && model.mode === "sidebar") {
      model.expandedLimits = !model.expandedLimits;
      model.limitsScroll = 0;
      return true;
    }
    if (key.text === "[" && model.mode === "sidebar") {
      model.limitsScroll = Math.max(0, model.limitsScroll - 3);
      return true;
    }
    if (key.text === "]" && model.mode === "sidebar") {
      model.limitsScroll += 3;
      return true;
    }
    if (key.text === "c" && model.mode === "sidebar") {
      const visible = activeAgents(model);
      const current = visible[model.cursor];
      if (current) {
        const tk = tabKeyFor(current);
        if (model.collapsedTabs.has(tk)) {
          model.collapsedTabs.delete(tk);
        } else {
          model.collapsedTabs.add(tk);
        }
        clampCursor(model, activeAgents(model).length);
      } else if (model.collapsedTabs.size > 0) {
        model.collapsedTabs.clear();
      }
      return true;
    }
    if (key.text === "w" && model.mode === "modal") {
      model.waitingOnly = !model.waitingOnly;
      model.cursor = 0;
      return true;
    }
  }

  if (model.mode === "sidebar") {
    if (key.name === "pageup") {
      model.limitsScroll = Math.max(0, model.limitsScroll - 5);
      return true;
    }
    if (key.name === "pagedown") {
      model.limitsScroll += 5;
      return true;
    }
  }

  // Limits tab scrolling
  if (model.mode === "modal" && model.tab === "limits") {
    if (key.name === "up" || (key.name === "char" && key.text === "k")) {
      model.limitsScroll = Math.max(0, model.limitsScroll - 1);
      return true;
    }
    if (key.name === "down" || (key.name === "char" && key.text === "j")) {
      model.limitsScroll += 1;
      return true;
    }
    return false;
  }

  // Agent list navigation & jump
  const rows = activeAgents(model);
  if (key.name === "up" || (key.name === "char" && key.text === "k")) {
    if (rows.length > 0) {
      model.cursor = (model.cursor - 1 + rows.length) % rows.length;
    }
    return true;
  }
  if (key.name === "down" || (key.name === "char" && key.text === "j")) {
    if (rows.length > 0) {
      model.cursor = (model.cursor + 1) % rows.length;
    }
    return true;
  }
  if (key.name === "enter") {
    if (rows[model.cursor]) {
      actions.onJump(rows[model.cursor]);
    }
    return true;
  }
  if (key.name === "char" && !key.ctrl && !key.alt && /^[1-9]$/.test(key.text)) {
    const idx = parseInt(key.text, 10) - 1;
    if (rows[idx]) {
      model.cursor = idx;
      actions.onJump(rows[idx]);
    }
    return true;
  }

  return false;
}
