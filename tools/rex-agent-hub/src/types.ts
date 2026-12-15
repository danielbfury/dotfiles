export type AgentState = "blocked" | "error" | "done" | "working" | "idle";

export interface GitStatus {
  branch: string;
  changed: number;
  ahead: number;
  behind: number;
}

export interface AgentRow {
  server: string | null;
  session_id: string;
  window_id: string;
  window_index: number;
  block_id: string;
  session: string;
  window_label: string;
  title: string;
  display_name: string;
  has_custom_title: boolean;
  pane_position: string;
  app: string;
  state: AgentState;
  kind: string;
  msg: string;
  cwd: string;
  updated: string;
  focused: boolean;
  git: GitStatus | null;
}

export interface RemoteHostState {
  label: string;
  reachable: boolean;
  error?: string;
}

export interface HubState {
  version: number;
  updated_at: string;
  daemon_pid: number;
  agents: AgentRow[];
  hosts: RemoteHostState[];
}

export interface QuotaWindow {
  id: string;
  label: string;
  used_pct: number;
  resets_at: string | null;
  window_minutes: number | null;
  pace_summary?: string | null;
  status?: string | null;
}

export interface RateLimitInfo {
  window: string;
  resets_at: string | null;
}

export interface ProviderBalance {
  label: string;
  amount: number;
  currency: string;
}

export interface TodayStats {
  in_tokens: number;
  out_tokens: number;
  cost_usd: number | null;
  sessions?: number;
}

export interface ProviderLimit {
  id: string;
  name: string;
  account?: string | null;
  active?: boolean;
  plan?: string | null;
  source: string;
  windows: QuotaWindow[];
  rate_limited?: RateLimitInfo | null;
  balance?: ProviderBalance | null;
  today?: TodayStats | null;
  week_cost_usd?: number | null;
  month_cost_usd?: number | null;
  error?: string | null;
  updated_at: string;
}

export interface LimitsState {
  version: number;
  updated_at: string;
  codexbar_available: boolean;
  providers: ProviderLimit[];
}
