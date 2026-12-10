import {
  type Color,
  drawBox,
  drawMeter,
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

export function formatCountdown(resetsAt: string | null | undefined, nowMs = Date.now()): string {
  if (!resetsAt) return "";
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return "";
  const diffSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  if (diffSec === 0) return "now";
  if (diffSec >= 86400) {
    const d = Math.floor(diffSec / 86400);
    const h = Math.floor((diffSec % 86400) / 3600);
    return h > 0 && d < 3 ? `${d}d${h}h` : `${d}d`;
  }
  if (diffSec >= 3600) {
    const h = Math.floor(diffSec / 3600);
    const m = Math.floor((diffSec % 3600) / 60);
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

function drawSeparator(frame: Frame, x: number, y: number, width: number, label = ""): void {
  if (width <= 0) return;
  if (!label) {
    text(frame, x, y, "─".repeat(width), STYLE_BORDER);
    return;
  }
  const head = `── ${label} `;
  const rest = Math.max(0, width - head.length);
  text(frame, x, y, truncate(head + "─".repeat(rest), width), STYLE_MUTED);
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
  return all.filter((p) => !p.id.startsWith("claude:") && !p.error);
}

function compactWindowRows(provider: ProviderLimit, expanded: boolean): QuotaWindow[] {
  if (expanded) return provider.windows;
  if (provider.id === "antigravity") {
    return provider.windows.filter((w) => w.used_pct > 0 || w.label.includes("Gemini")).slice(0, 3);
  }
  return provider.windows.slice(0, 3);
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
  const labelW = compact ? 7 : 12;
  const pctStr = `${Math.round(win.used_pct).toString().padStart(3, " ")}%`;
  const cd = formatCountdown(win.resets_at, nowMs);
  const cdStr = cd ? ` ${cd.padStart(compact ? 4 : 5, " ")}` : "";
  const rightLen = pctStr.length + cdStr.length;
  const barW = Math.max(4, width - labelW - rightLen - 2);

  const lbl = truncate(win.label, labelW).padEnd(labelW, " ");
  text(frame, x, y, lbl, STYLE_DETAIL);

  const barX = x + labelW + 1;
  if (barW >= 4) {
    drawMeter(
      frame,
      { x: barX, y, columns: barW, rows: 1 },
      win.used_pct / 100,
      { style: { fg: meterColor(win.used_pct) }, track: { fg: "#30363d" } },
    );
  }

  const rightX = barX + barW + 1;
  text(frame, rightX, y, pctStr, { fg: meterColor(win.used_pct), bold: win.used_pct >= 80 });
  if (cdStr) {
    text(frame, rightX + pctStr.length, y, cdStr, STYLE_MUTED);
  }
}

function renderLimitsBlock(
  frame: Frame,
  rect: Rect,
  limits: LimitsState | null,
  expanded: boolean,
  scroll: number,
  compact: boolean,
): void {
  if (rect.rows <= 0 || rect.columns <= 4) return;
  const providers = primaryProvidersForSidebar(limits, expanded);
  const nowMs = Date.now();

  type LineItem =
    | { kind: "header"; provider: ProviderLimit }
    | { kind: "window"; win: QuotaWindow }
    | { kind: "pace"; text: string; warn: boolean }
    | { kind: "meta"; text: string }
    | { kind: "error"; text: string }
    | { kind: "gap" };

  const lines: LineItem[] = [];

  for (const p of providers) {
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
      if (p.today && (p.today.cost_usd != null || p.today.in_tokens > 0 || p.today.out_tokens > 0)) {
        const parts: string[] = [];
        if (p.today.cost_usd != null) parts.push(`today ${formatMoney(p.today.cost_usd)}`);
        if (p.today.in_tokens > 0 || p.today.out_tokens > 0) {
          parts.push(`in ${formatTokens(p.today.in_tokens)} out ${formatTokens(p.today.out_tokens)}`);
        }
        lines.push({ kind: "meta", text: parts.join(" · ") });
      }
    }
    if (!compact) lines.push({ kind: "gap" });
  }

  if (lines.length === 0) {
    text(frame, rect.x, rect.y, limits ? "No quota data yet" : "Loading quotas…", STYLE_MUTED);
    return;
  }

  const maxScroll = Math.max(0, lines.length - rect.rows);
  const offset = Math.max(0, Math.min(scroll, maxScroll));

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
      const titleText = !compact && p.plan ? `${p.name} (${p.plan})` : p.name;
      cx = text(frame, cx, y, truncate(titleText, Math.max(4, rect.columns - 14)), STYLE_HEADER);
      if (p.balance) {
        const balStr = `${p.balance.label.replace(/ balance/i, "")} ${formatMoney(p.balance.amount, p.balance.currency)}`;
        const rightX = Math.max(cx + 1, rect.x + rect.columns - balStr.length);
        if (rightX < rect.x + rect.columns) {
          text(frame, rightX, y, truncate(balStr, rect.x + rect.columns - rightX), {
            fg: "#56d4dd",
            bold: true,
          });
        }
      }
    } else if (item.kind === "window") {
      drawQuotaRow(frame, rect.x + 1, y, rect.columns - 1, item.win, nowMs, compact);
    } else if (item.kind === "pace") {
      text(
        frame,
        rect.x + 2,
        y,
        truncate(item.text, rect.columns - 2),
        item.warn ? STYLE_WAITING_TEXT : STYLE_MUTED,
      );
    } else if (item.kind === "meta") {
      text(frame, rect.x + 2, y, truncate(item.text, rect.columns - 2), STYLE_MUTED);
    } else if (item.kind === "error") {
      text(frame, rect.x + 2, y, truncate(`! ${item.text}`, rect.columns - 2), { fg: "#ff6166" });
    }
  }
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

  const area = inset(frame.rect, [0, 1]);
  const allAgents = model.state?.agents ?? [];
  const tree = buildSidebarTree(allAgents, model.collapsedTabs);
  clampCursor(model, tree.visibleAgents.length);

  const limitsRows = model.expandedLimits
    ? Math.max(10, Math.floor(area.rows * 0.55))
    : Math.min(13, Math.max(6, Math.floor(area.rows * 0.42)));

  const [headerRect, listRect, sepRect, limitsRect, footerRect] = split(
    area,
    "rows",
    [2, -1, 1, limitsRows, 1],
  );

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
  drawSeparator(
    frame,
    sepRect.x,
    sepRect.y,
    sepRect.columns,
    model.expandedLimits ? "limits (all)" : "limits",
  );
  renderLimitsBlock(frame, limitsRect, model.limits, model.expandedLimits, model.limitsScroll, true);

  // Footer
  const hint = "1-9 jump · c fold · l limits · q";
  text(frame, footerRect.x, footerRect.y, truncate(hint, footerRect.columns), STYLE_MUTED);
}

function renderModalView(frame: Frame, model: UIModel): void {
  model.rowRects = [];
  model.tabRects = [];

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
    renderLimitsBlock(frame, bodyRect, model.limits, true, model.limitsScroll, false);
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
    if (m.action === "scroll-up") {
      if (model.tab === "limits" || (model.mode === "sidebar" && model.expandedLimits)) {
        model.limitsScroll = Math.max(0, model.limitsScroll - 2);
      } else {
        model.cursor = Math.max(0, model.cursor - 1);
      }
      return true;
    }
    if (m.action === "scroll-down") {
      if (model.tab === "limits" || (model.mode === "sidebar" && model.expandedLimits)) {
        model.limitsScroll += 2;
      } else {
        const rows = activeAgents(model);
        model.cursor = Math.min(Math.max(0, rows.length - 1), model.cursor + 1);
      }
      return true;
    }
    if (m.action === "press" && m.button === "left") {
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
