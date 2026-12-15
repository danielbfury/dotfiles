import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = homedir();

export const CACHE_DIR = join(
  process.env.XDG_CACHE_HOME || join(HOME, ".cache"),
  "rex-agent-hub",
);

export const STATE_PATH = join(CACHE_DIR, "state.json");
export const LIMITS_PATH = join(CACHE_DIR, "limits.json");
export const PID_PATH = join(CACHE_DIR, "daemon.pid");
export const LOG_PATH = join(CACHE_DIR, "daemon.log");

function firstExisting(candidates: Array<string | undefined>, fallback: string): string {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

export function findRexBin(): string {
  return firstExisting(
    [
      process.env.REX_BIN,
      process.env.REX_BIN_DIR ? join(process.env.REX_BIN_DIR, "rex") : undefined,
      "/opt/homebrew/bin/rex",
      "/usr/local/bin/rex",
      join(
        HOME,
        "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
      ),
      "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex",
      "/usr/bin/rex",
    ],
    "rex",
  );
}

export function findCodexBarBin(): string | null {
  const found = firstExisting(
    [
      process.env.CODEXBAR_BIN,
      "/opt/homebrew/bin/codexbar",
      "/usr/local/bin/codexbar",
      "/Applications/CodexBar.app/Contents/Helpers/CodexBarCLI",
    ],
    "",
  );
  return found || null;
}

export function findOpenCodeBin(): string | null {
  const found = firstExisting(
    [
      process.env.OPENCODE_BIN,
      "/opt/homebrew/bin/opencode",
      "/usr/local/bin/opencode",
      join(HOME, ".opencode/bin/opencode"),
    ],
    "",
  );
  return found || null;
}

export function findCodexBin(): string | null {
  const found = firstExisting(
    [
      process.env.CODEX_BIN,
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      join(HOME, ".local/bin/codex"),
      join(HOME, ".bun/bin/codex"),
      "/Applications/Codex.app",
    ],
    "",
  );
  return found || null;
}

export function findGitBin(): string {
  return firstExisting(["/opt/homebrew/bin/git", "/usr/bin/git", "/usr/local/bin/git"], "git");
}

export function shortenHome(path: string): string {
  if (!path) return "";
  if (path === HOME) return "~";
  if (path.startsWith(HOME + "/")) return "~" + path.slice(HOME.length);
  return path;
}
