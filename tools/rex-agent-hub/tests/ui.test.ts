import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createTestApp } from "tui";
import {
  parseAuthSwitcherState,
  parseCodexBarEntry,
  readOpenCodeTodayStats,
} from "../src/quotas.ts";
import {
  buildSidebarTree,
  createUIModel,
  formatCountdown,
  handleHubKey,
  renderHub,
} from "../src/render.ts";
import { cleanDisplayName, computePanePositions, normalizeAppName } from "../src/rex.ts";
import type { AgentRow, HubState, LimitsState } from "../src/types.ts";

const sampleAgents: AgentRow[] = [
  {
    server: null,
    session_id: "session:1",
    window_id: "window:1",
    window_index: 1,
    block_id: "block:1",
    session: "dotfiles",
    window_label: "Window 1",
    title: "OC | Fix auth flow",
    display_name: "Fix auth flow",
    has_custom_title: true,
    pane_position: "",
    app: "opencode",
    state: "blocked",
    kind: "permission",
    msg: "Bash: git push",
    cwd: "~/projects/dotfiles",
    updated: "2026-12-09T13:00:00Z",
    focused: false,
    git: { branch: "main", changed: 2, ahead: 1, behind: 0 },
  },
  {
    server: null,
    session_id: "session:2",
    window_id: "window:2",
    window_index: 2,
    block_id: "block:2",
    session: "api",
    window_label: "Window 2",
    title: "",
    display_name: "api",
    has_custom_title: false,
    pane_position: "",
    app: "antigravity",
    state: "working",
    kind: "",
    msg: "Running tests…",
    cwd: "~/work/api",
    updated: "2026-12-09T13:05:00Z",
    focused: true,
    git: { branch: "feat/hub", changed: 0, ahead: 0, behind: 0 },
  },
];

const sampleState: HubState = {
  version: 1,
  updated_at: "2026-12-09T13:05:00Z",
  daemon_pid: 1234,
  agents: sampleAgents,
  hosts: [],
};

const sampleLimits: LimitsState = {
  version: 1,
  updated_at: "2026-12-09T13:05:00Z",
  codexbar_available: true,
  providers: [
    {
      id: "antigravity",
      name: "Antigravity",
      source: "codexbar:cli",
      windows: [
        {
          id: "g5h",
          label: "Gemini 5h",
          used_pct: 32,
          resets_at: new Date(Date.now() + 3600_000).toISOString(),
          window_minutes: 300,
        },
        {
          id: "g7d",
          label: "Gemini 7d",
          used_pct: 46,
          resets_at: new Date(Date.now() + 5 * 86400_000).toISOString(),
          window_minutes: 10080,
        },
      ],
      updated_at: "2026-12-09T13:05:00Z",
    },
    {
      id: "opencodego",
      name: "OpenCode Go+",
      source: "codexbar:web",
      windows: [
        {
          id: "primary",
          label: "5h",
          used_pct: 38,
          resets_at: new Date(Date.now() + 5400_000).toISOString(),
          window_minutes: 300,
        },
        {
          id: "secondary",
          label: "7d",
          used_pct: 24,
          resets_at: new Date(Date.now() + 4 * 86400_000).toISOString(),
          window_minutes: 10080,
        },
        {
          id: "tertiary",
          label: "30d",
          used_pct: 97,
          resets_at: new Date(Date.now() + 12 * 86400_000).toISOString(),
          window_minutes: 43200,
          pace_summary: "37% in deficit | Runs out in 11h",
        },
      ],
      balance: { label: "Zen balance", amount: 26.61, currency: "USD" },
      updated_at: "2026-12-09T13:05:00Z",
    },
    {
      id: "claude",
      name: "Claude",
      plan: "Claude Max 5x",
      source: "codexbar:web",
      windows: [
        { id: "primary", label: "5h", used_pct: 0, resets_at: null, window_minutes: 300 },
        {
          id: "secondary",
          label: "7d",
          used_pct: 100,
          resets_at: new Date(Date.now() + 86400_000).toISOString(),
          window_minutes: 10080,
        },
      ],
      balance: { label: "Extra usage", amount: 5.88, currency: "USD" },
      updated_at: "2026-12-09T13:05:00Z",
    },
  ],
};

describe("agent normalization & helpers", () => {
  it("normalizes all 5 target agent names", () => {
    assert.equal(normalizeAppName("agy"), "antigravity");
    assert.equal(normalizeAppName("antigravity"), "antigravity");
    assert.equal(normalizeAppName("opencode-v2"), "opencode");
    assert.equal(normalizeAppName("claude"), "claude-code");
    assert.equal(normalizeAppName("codex"), "codex");
    assert.equal(normalizeAppName("pi"), "pi");
  });

  it("cleans OpenCode and Claude title prefixes and falls back to cwd folder over Onboarding", () => {
    assert.equal(cleanDisplayName("OC | My Task", "opencode", "sess", ""), "My Task");
    assert.equal(cleanDisplayName("✳ refactor auth", "claude-code", "sess", ""), "refactor auth");
    assert.equal(cleanDisplayName("", "antigravity", "api", ""), "api");
    assert.equal(
      cleanDisplayName("OpenCode", "opencode", "Onboarding", "Window abc", "/Users/ice/projects/dotfiles"),
      "dotfiles",
    );
  });

  it("computes spatial pane positions for single, horizontal, vertical, and 3+ splits", () => {
    const single = computePanePositions([{ block_id: "b1", rect: { x: 0, y: 0, w: 1, h: 1 } }]);
    assert.equal(single.get("b1"), "");

    const horiz = computePanePositions([
      { block_id: "bR", rect: { x: 0.5, y: 0, w: 0.5, h: 1 } },
      { block_id: "bL", rect: { x: 0, y: 0, w: 0.5, h: 1 } },
    ]);
    assert.equal(horiz.get("bL"), "left");
    assert.equal(horiz.get("bR"), "right");

    const vert = computePanePositions([
      { block_id: "bBot", rect: { x: 0, y: 0.5, w: 1, h: 0.5 } },
      { block_id: "bTop", rect: { x: 0, y: 0, w: 1, h: 0.5 } },
    ]);
    assert.equal(vert.get("bTop"), "top");
    assert.equal(vert.get("bBot"), "bottom");

    const triple = computePanePositions([
      { block_id: "b3", rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } },
      { block_id: "b1", rect: { x: 0, y: 0, w: 0.5, h: 1 } },
      { block_id: "b2", rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 } },
    ]);
    assert.equal(triple.get("b1"), "#1");
    assert.equal(triple.get("b2"), "#2");
    assert.equal(triple.get("b3"), "#3");
  });

  it("formats reset countdowns cleanly", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    assert.equal(formatCountdown("2026-12-09T12:45:00Z", now), "45m");
    assert.equal(formatCountdown("2026-12-09T14:30:00Z", now), "2h30m");
    assert.equal(formatCountdown("2026-12-14T12:00:00Z", now), "5d");
  });
});

describe("codexbar parser", () => {
  it("parses antigravity extraRateWindows and opencodego 5h/7d/30d + Zen balance", () => {
    const agy = parseCodexBarEntry({
      provider: "antigravity",
      source: "cli",
      usage: {
        extraRateWindows: [
          {
            id: "antigravity-quota-summary-gemini-5h",
            title: "Gemini 5-hour",
            window: { usedPercent: 32.6, windowMinutes: 300, resetsAt: "2026-12-09T14:21:14Z" },
          },
          {
            id: "antigravity-quota-summary-3p-weekly",
            title: "Claude/GPT weekly",
            window: { usedPercent: 16.3, windowMinutes: 10080, resetsAt: "2026-12-13T14:18:14Z" },
          },
        ],
      },
    });
    assert.equal(agy.name, "Antigravity");
    assert.equal(agy.windows.length, 2);
    assert.equal(agy.windows[0].label, "Gemini 5h");
    assert.equal(agy.windows[1].label, "3P 7d");

    const oc = parseCodexBarEntry({
      provider: "opencodego",
      source: "web",
      usage: {
        primary: { usedPercent: 37.8, windowMinutes: 300, resetsAt: "2026-12-09T14:54:54Z" },
        secondary: { usedPercent: 23.5, windowMinutes: 10080, resetsAt: "2026-12-13T23:59:59Z" },
        tertiary: { usedPercent: 97.5, windowMinutes: 43200, resetsAt: "2026-12-21T11:37:08Z" },
        providerCost: { used: 26.61, currencyCode: "USD", period: "Zen balance" },
      },
    });
    assert.equal(oc.windows.length, 3);
    assert.deepEqual(
      oc.windows.map((w) => w.label),
      ["5h", "7d", "30d"],
    );
    assert.equal(oc.balance?.label, "Zen balance");
    assert.equal(oc.balance?.amount, 26.61);
  });

  it("parses auth-switcher state with >100% utilization, active sorting, and rate limit info", () => {
    const now = Date.parse("2026-12-15T13:46:00Z");
    const parsed = parseAuthSwitcherState(
      {
        currentAccount: "fd",
        usage: {
          dan: {
            session5h: { utilization: 1.02, reset: Math.floor((now + 23 * 60_000) / 1000), status: "rejected" },
            weekly7d: { utilization: 0.73, reset: Math.floor((now + 44 * 3600_000) / 1000), status: "allowed" },
            weekly7dFable: { utilization: 0, reset: Math.floor((now + 44 * 3600_000) / 1000), status: "normal" },
            rejected: {
              utilization: 1,
              reset: Math.floor((now + 23 * 60_000) / 1000),
              status: "rejected",
              prefix: "anthropic-ratelimit-unified-5h",
            },
            timestamp: "2026-12-15T13:45:00Z",
          },
          fd: {
            session5h: { utilization: 0.08, reset: Math.floor((now + 273 * 60_000) / 1000), status: "allowed" },
            weekly7d: { utilization: 0.9, reset: Math.floor((now + 81 * 3600_000) / 1000), status: "allowed_warning" },
            timestamp: "2026-12-15T13:46:00Z",
          },
          js: {
            session5h: { utilization: 1.1, reset: Math.floor((now + 173 * 60_000) / 1000), status: "rejected" },
            weekly7d: { utilization: 0.75, reset: Math.floor((now + 57 * 3600_000) / 1000), status: "allowed_warning" },
            rejected: {
              utilization: 1,
              reset: Math.floor((now + 173 * 60_000) / 1000),
              status: "rejected",
              prefix: "anthropic-ratelimit-unified-5h",
            },
            timestamp: "2026-12-15T13:44:00Z",
          },
        },
      },
      now,
    );

    // Active account ("fd") is sorted first
    assert.deepEqual(
      parsed.map((p) => p.id),
      ["claude:fd", "claude:dan", "claude:js"],
    );
    assert.equal(parsed[0].active, true);
    assert.equal(parsed[0].name, "Claude · fd");
    assert.equal(Math.round(parsed[0].windows[0].used_pct), 8);
    assert.equal(Math.round(parsed[0].windows[1].used_pct), 90);

    // >100% utilization is preserved (not treated as 1.02% / 1.1%)
    assert.equal(Math.round(parsed[1].windows[0].used_pct), 102);
    assert.equal(parsed[1].rate_limited?.window, "5h");
    assert.equal(parsed[1].windows.length, 3); // 5h, 7d, 7d Fable
    assert.equal(Math.round(parsed[2].windows[0].used_pct), 110);
    assert.equal(parsed[2].rate_limited?.window, "5h");

    // Account with reset 5h window (0% and reset=0) still shows 5h=0% while inactive legacy accounts stay hidden
    const resetParsed = parseAuthSwitcherState(
      {
        currentAccount: "fd",
        usage: {
          primary: {
            session5h: { utilization: 0, reset: 0, status: "" },
            weekly7d: { utilization: 0, reset: 0, status: "" },
          },
          dan: {
            session5h: { utilization: 0, reset: 0, status: "" },
            weekly7d: { utilization: 0.73, reset: Math.floor((now + 44 * 3600_000) / 1000), status: "allowed" },
          },
        },
      },
      now,
    );
    assert.deepEqual(
      resetParsed.map((p) => p.id),
      ["claude:dan"],
    );
    assert.deepEqual(
      resetParsed[0].windows.map((w) => [w.id, Math.round(w.used_pct)]),
      [
        ["5h", 0],
        ["7d", 73],
      ],
    );
  });
});

describe("tui-sdk sidebar & modal rendering + interaction", () => {
  it("groups split opencode panes under Tab 2 with deduplicated git header and click-to-collapse", () => {
    const groupedAgents: AgentRow[] = [
      {
        server: null,
        session_id: "session:1",
        window_id: "window:1",
        window_index: 1,
        block_id: "block:agy",
        session: "Onboarding",
        window_label: "Window 25a51ec3",
        title: "",
        display_name: "dotfiles",
        has_custom_title: false,
        pane_position: "",
        app: "antigravity",
        state: "working",
        kind: "",
        msg: "",
        cwd: "~/projects/dotfiles",
        updated: "2026-12-09T17:30:00Z",
        focused: true,
        git: { branch: "main", changed: 17, ahead: 0, behind: 0 },
      },
      {
        server: null,
        session_id: "session:1",
        window_id: "window:2",
        window_index: 2,
        block_id: "block:oc-right",
        session: "Onboarding",
        window_label: "Window fa698df5",
        title: "OpenCode",
        display_name: "dotfiles",
        has_custom_title: false,
        pane_position: "right",
        app: "opencode",
        state: "idle",
        kind: "",
        msg: "",
        cwd: "~/projects/dotfiles",
        updated: "2026-12-09T17:32:00Z",
        focused: false,
        git: { branch: "main", changed: 17, ahead: 0, behind: 0 },
      },
      {
        server: null,
        session_id: "session:1",
        window_id: "window:2",
        window_index: 2,
        block_id: "block:oc-left",
        session: "Onboarding",
        window_label: "Window fa698df5",
        title: "OpenCode",
        display_name: "dotfiles",
        has_custom_title: false,
        pane_position: "left",
        app: "opencode",
        state: "idle",
        kind: "",
        msg: "",
        cwd: "~/projects/dotfiles",
        updated: "2026-12-09T17:31:00Z",
        focused: false,
        git: { branch: "main", changed: 17, ahead: 0, behind: 0 },
      },
    ];

    const tree = buildSidebarTree(groupedAgents, new Set());
    // Spatial order: agy (Tab 1), then opencode left, then opencode right (Tab 2)
    assert.deepEqual(
      tree.visibleAgents.map((a) => a.block_id),
      ["block:agy", "block:oc-left", "block:oc-right"],
    );

    const model = createUIModel("sidebar");
    model.state = { ...sampleState, agents: groupedAgents };
    model.limits = sampleLimits;
    const jumped: string[] = [];

    const app = createTestApp({
      columns: 36,
      rows: 28,
      mouse: true,
      view: (frame) => renderHub(frame, model),
      keys: (key) =>
        handleHubKey(key, model, {
          onJump: (a) => jumped.push(a.block_id),
          onRefresh: () => {},
          onQuit: () => {},
        }),
    });

    const screenText = app.screen().join("\n");
    assert.match(screenText, /▾ Tab 1 · dotfiles/);
    assert.match(screenText, /▾ Tab 2 · dotfiles/);
    assert.match(screenText, /opencode \(left\)/);
    assert.match(screenText, /opencode \(right\)/);

    // Pressing 2 jumps to opencode (left), pressing 3 jumps to opencode (right)
    app.press("2");
    app.press("3");
    assert.deepEqual(jumped, ["block:oc-left", "block:oc-right"]);

    // Click Tab 2 header to collapse it
    const tab2Pos = app.find("Tab 2");
    assert.ok(tab2Pos, "expected Tab 2 header on screen");
    app.click(tab2Pos.x, tab2Pos.y);
    const collapsedText = app.screen().join("\n");
    assert.match(collapsedText, /▸ Tab 2 · dotfiles/);
    assert.doesNotMatch(collapsedText, /opencode \(left\)/);

    // Click Tab 2 header again to expand it
    const collapsedPos = app.find("Tab 2");
    assert.ok(collapsedPos);
    app.click(collapsedPos.x, collapsedPos.y);
    assert.match(app.screen().join("\n"), /opencode \(left\)/);
  });

  it("renders sidebar with waiting badge, agents, and limits, and jumps on click or number key", () => {
    const model = createUIModel("sidebar");
    model.state = sampleState;
    model.limits = sampleLimits;
    const jumped: string[] = [];

    const app = createTestApp({
      columns: 34,
      rows: 28,
      mouse: true,
      view: (frame) => renderHub(frame, model),
      keys: (key) =>
        handleHubKey(key, model, {
          onJump: (a) => jumped.push(a.block_id),
          onRefresh: () => {},
          onQuit: () => {},
        }),
    });

    const screenText = app.screen().join("\n");
    assert.match(screenText, /1 waiting/);
    assert.match(screenText, /Fix auth flow/);
    assert.match(screenText, /Antigravity/);
    assert.match(screenText, /OpenCode Go\+/);
    assert.match(screenText, /\$26\.61/);

    app.press("2");
    assert.deepEqual(jumped, ["block:2"]);

    const pos = app.find("Fix auth flow");
    assert.ok(pos, "expected Fix auth flow on screen");
    app.click(pos.x, pos.y);
    assert.deepEqual(jumped, ["block:2", "block:1"]);
  });

  it("renders readable aligned limits with [ACTIVE], LIMIT badges, and non-truncated Gemini labels", () => {
    const model = createUIModel("sidebar");
    model.state = sampleState;
    model.limits = {
      version: 1,
      updated_at: "2026-12-15T13:46:00Z",
      codexbar_available: true,
      providers: [
        sampleLimits.providers[0],
        {
          id: "claude:fd",
          name: "Claude · fd",
          account: "fd",
          active: true,
          source: "auth-switcher",
          windows: [
            {
              id: "5h",
              label: "5h",
              used_pct: 8,
              resets_at: new Date(Date.now() + 270 * 60_000).toISOString(),
              window_minutes: 300,
              status: "allowed",
            },
            {
              id: "7d",
              label: "7d",
              used_pct: 90,
              resets_at: new Date(Date.now() + 81 * 3600_000).toISOString(),
              window_minutes: 10080,
              status: "allowed_warning",
            },
          ],
          updated_at: "2026-12-15T13:46:00Z",
        },
        {
          id: "claude:dan",
          name: "Claude · dan",
          account: "dan",
          active: false,
          source: "auth-switcher",
          rate_limited: { window: "5h", resets_at: new Date(Date.now() + 23 * 60_000).toISOString() },
          windows: [
            {
              id: "5h",
              label: "5h",
              used_pct: 102,
              resets_at: new Date(Date.now() + 23 * 60_000).toISOString(),
              window_minutes: 300,
              status: "rejected",
            },
            {
              id: "7d",
              label: "7d",
              used_pct: 73,
              resets_at: new Date(Date.now() + 44 * 3600_000).toISOString(),
              window_minutes: 10080,
              status: "allowed",
            },
          ],
          updated_at: "2026-12-15T13:46:00Z",
        },
      ],
    };

    const app = createTestApp({
      columns: 42,
      rows: 36,
      mouse: true,
      view: (frame) => renderHub(frame, model),
      keys: (key) =>
        handleHubKey(key, model, {
          onJump: () => {},
          onRefresh: () => {},
          onQuit: () => {},
        }),
    });

    const lines = app.screen();
    const screenText = lines.join("\n");
    assert.match(screenText, /Gem 5h/);
    assert.match(screenText, /Gem 7d/);
    assert.doesNotMatch(screenText, /Gemini…/);
    assert.match(screenText, /Claude · fd \[ACTIVE\]/);
    assert.match(screenText, /Claude · dan\s+LIMIT 5h/);
    assert.match(screenText, /102%/);

    // At least 2 blank lines separate consecutive provider/account blocks
    const fdIdx = lines.findIndex((line) => line.includes("Claude · fd [ACTIVE]"));
    const danIdx = lines.findIndex((line) => line.includes("Claude · dan"));
    assert.ok(fdIdx >= 0 && danIdx > fdIdx);
    const between = lines.slice(fdIdx + 1, danIdx);
    assert.equal(between[between.length - 1].trim(), "");
    assert.equal(between[between.length - 2].trim(), "");

    // Every quota bar percentage aligns in the exact same column
    const pctCols = lines
      .filter((line) => /[█░]{6,}\s+\d+%/.test(line))
      .map((line) => line.indexOf("%"));
    assert.ok(pctCols.length >= 6, `expected >= 6 quota rows, got ${pctCols.length}`);
    assert.equal(new Set(pctCols).size, 1, `expected aligned % column, got ${JSON.stringify(pctCols)}`);
  });

  it("renders modal with fuzzy filtering, Tab limits view, and Esc exit", () => {
    const model = createUIModel("modal");
    model.state = sampleState;
    model.limits = sampleLimits;
    let quitCount = 0;
    const jumped: string[] = [];

    const app = createTestApp({
      columns: 90,
      rows: 28,
      mouse: true,
      view: (frame) => renderHub(frame, model),
      keys: (key) =>
        handleHubKey(key, model, {
          onJump: (a) => jumped.push(a.block_id),
          onRefresh: () => {},
          onQuit: () => {
            quitCount += 1;
          },
        }),
    });

    // Switch to Limits tab and check detailed pace warning
    app.press("tab");
    const limitsScreen = app.screen().join("\n");
    assert.match(limitsScreen, /37% in deficit/);
    assert.match(limitsScreen, /Claude Max 5x/);

    // Switch back to Agents, filter for "api", press Enter to jump
    app.press("tab");
    app.press("/");
    app.type("api");
    app.press("enter");
    assert.deepEqual(jumped, ["block:2"]);

    // Escape clears query first, second Escape closes modal
    app.press("escape");
    assert.equal(model.query, "");
    assert.equal(quitCount, 0);
    app.press("escape");
    assert.equal(quitCount, 1);
  });

  it("reads OpenCode today stats directly from SQLite without spawning CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "rex-oc-stats-"));
    const dbPath = join(dir, "opencode.db");
    try {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE session_v2 (
          id TEXT PRIMARY KEY,
          parent_id TEXT
        );
        CREATE TABLE session_message (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          type TEXT NOT NULL,
          time_created INTEGER NOT NULL,
          data TEXT NOT NULL
        );
      `);

      const now = new Date(2026, 11, 15, 14, 0, 0);
      const todayMs = new Date(2026, 11, 15, 9, 30, 0).getTime();
      const yesterdayMs = new Date(2026, 11, 14, 23, 59, 0).getTime();

      db.prepare("INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)").run("ses_root", null);
      db.prepare("INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)").run("ses_child", "ses_root");
      db.prepare("INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)").run("ses_old", null);

      const insertMsg = db.prepare(
        "INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)",
      );
      // Today root assistant message
      insertMsg.run(
        "m1",
        "ses_root",
        "assistant",
        todayMs,
        JSON.stringify({ cost: 1.25, tokens: { input: 100, output: 50, reasoning: 10, cache: { write: 400 } } }),
      );
      // Today subagent assistant message (included in tokens/cost, not top-level session count)
      insertMsg.run(
        "m2",
        "ses_child",
        "assistant",
        todayMs + 1000,
        JSON.stringify({ cost: 0.5, tokens: { input: 200, output: 30, reasoning: 5, cache: { write: 100 } } }),
      );
      // Today non-assistant message (ignored)
      insertMsg.run(
        "m3",
        "ses_root",
        "user",
        todayMs + 2000,
        JSON.stringify({ cost: 99, tokens: { input: 9999 } }),
      );
      // Yesterday assistant message (ignored)
      insertMsg.run(
        "m4",
        "ses_old",
        "assistant",
        yesterdayMs,
        JSON.stringify({ cost: 10, tokens: { input: 5000, output: 1000 } }),
      );
      db.close();

      const stats = readOpenCodeTodayStats(dbPath, now);
      assert.deepEqual(stats, {
        in_tokens: 800,
        out_tokens: 95,
        cost_usd: 1.75,
        sessions: 1,
      });

      assert.equal(readOpenCodeTodayStats(join(dir, "missing.db"), now), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
