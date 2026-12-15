---
name: browse
description: Control the user's real browser (Chrome-family via extension, or Firefox-family via WebDriver BiDi) using the `browse` CLI instead of an MCP server. Use for navigating websites, interacting with logged-in web apps, taking snapshots/screenshots, capturing network/console logs, or running Playwright-style browser scripts.
---

# browse CLI

Use the native `browse` CLI (`~/.local/bin/browse`) to drive the user's real browser through the single shared relay (`http://127.0.0.1:19988`, auto-started on demand).

## Discovery

The CLI self-documents every tool and flag for the installed version:

```bash
browse status            # relay, connected browser(s), and open tabs
browse tools             # list all available browser tools
browse <tool> --help     # exact options and positional arguments for a tool
```

## Core Workflow

1. **Check connection / existing tabs** when needed:
   ```bash
   browse status
   browse tabs
   ```
2. **Open a page** (opens a background tab and prints its `tab` ID — keep this ID and pass `--tab <id>` to subsequent commands):
   ```bash
   browse navigate https://example.com --waitUntil settle
   ```
3. **Observe before acting** using compact snapshots (prefer snapshot refs like `e12` over guessing CSS selectors):
   ```bash
   browse snapshot --tab 12
   browse snapshot --tab 12 --interactive
   browse snapshot --tab 12 --find "Sign in"
   browse snapshot --tab 12 --delta
   ```
4. **Act on refs** (or pass `--json '<object>'` for structured arguments):
   ```bash
   browse click e12 --tab 12
   browse fill e5 "hello" --tab 12
   browse press Enter --tab 12
   browse screenshot --tab 12 --output /tmp/page.png
   ```
5. **Multi-step flows with `execute`** (runs an async JS body in the relay sandbox with Playwright-style `page`, `snapshot()`, `ref("e12")`, `handoff()`, `browse.<tool>()`, `state`):
   ```bash
   browse execute --tab 12 --code 'await ref("e12").click(); return await snapshot({ delta: true })'
   browse execute --file /path/to/script.js --tab 12
   ```
6. **Close tabs you opened** when done:
   ```bash
   browse tabs close --tab 12
   ```

## Important Rules

- **Always pass `--tab <id>`** after `navigate` (or `tabs new`) so commands target the right tab instead of opening extra tabs.
- **Human-in-the-loop gates:** For sign-in, 2FA, payment confirmation, or anti-bot / CAPTCHA challenges, call `browse handoff "<reason>" --tab <id>` (or `await handoff(...)` inside `execute`) so the user can complete it directly in the browser — never try to bypass or retry-loop a blocked site.
- **Verify state:** Use `browse wait_for` or a fresh `browse snapshot --delta` after interactions rather than blind sleeps.
- **Keep the relay healthy:** If the extension isn't connected, run `browse status` and report `nextStep` to the user.
