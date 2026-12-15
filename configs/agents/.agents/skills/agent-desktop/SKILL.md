---
name: agent-desktop
description: Operate native desktop apps on macOS (not web pages) through accessibility trees with the agent-desktop CLI. Use for desktop GUI tasks such as observing controls, clicking, editing fields, navigating menus, managing windows, launching apps or reading notifications. For websites in the user's Chrome, use the browse tools instead.
---

# agent-desktop

Native desktop automation CLI from Vercel Labs (https://github.com/vercel-labs/agent-desktop),

## Start here

This file is a pointer, not the usage guide. The guide is compiled into the binary and matches
the installed version. Load it before the first `agent-desktop` command and follow it:

```bash
agent-desktop skills get desktop | jq -r .data.content    # the loop, headless rule, workflows, recovery
agent-desktop skills get platform | jq -r .data.content   # macOS setup, permissions, headless refusals
```

`skills get` prints a JSON envelope; the markdown is in `.data.content`. Add `--full` to include
every reference, or name one reference as a second argument. `agent-desktop skills list` shows
what the installed version has.

## Rules that hold even if the guide fails to load

- Every operation is headless by default. Add `--headed` only when the user explicitly asked for
  a visible or foreground operation. Never switch to headed mode to recover from a failure; if an
  operation returns `POLICY_DENIED`, stop and tell the user it needs headed mode.
- `close-app --force` discards unsaved work. Use it only when the user accepts that.
- Check setup with `agent-desktop status` (permissions, `supported_surfaces`). Ask the user before
  opening permission prompts or `agent-desktop permissions --guide`.
- Observe, act, verify: take a snapshot, act on a ref from it, then confirm with a fresh snapshot
  or a `wait`, never a fixed sleep.
