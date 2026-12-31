---
name: bloodpomp
description: >-
  Make narrated code and architecture explainer films with bloodpomp (also
  spelled "bloodpump"), the Blood kit for the Bloodshot engine: dark page,
  morphing code, rooms the camera dives into, charts, effects, 3D objects made
  in code. Use when asked to script, time, build, check or render an explainer
  about code, a refactor, a design pattern or a system with bloodpomp or
  bloodshot; to make a 3D object in code for such a film; or to turn existing
  narration into one.
---

# Bloodpomp

This is only a pointer. The guides live in the public repository
<https://github.com/danielbfury/bloodpomp>, checked out at
`~/projects/bloodpomp`. Get the checkout ready, then follow the guide in it.

## 1. Get the checkout ready

Never reset, stash, switch branches or overwrite anything in the checkout.

**If `~/projects/bloodpomp` does not exist**, clone it:

```bash
GIT_TERMINAL_PROMPT=0 git clone https://github.com/danielbfury/bloodpomp.git \
  ~/projects/bloodpomp
```

**If it exists**, update it. This does nothing unless the tree is clean and on
`main`:

```bash
cd ~/projects/bloodpomp && git status --short --branch &&
  if [ -z "$(git status --porcelain)" ] && [ "$(git branch --show-current)" = main ]
  then
    GIT_TERMINAL_PROMPT=0 git fetch origin main &&
      git merge --ff-only origin/main
  else echo "not updated: local changes or another branch"; fi
```

If it was not updated, the network is down, or the fast-forward is refused
because `main` has diverged, leave the checkout as it is, tell the user, and
carry on with what is there.

**Then check the engine**, in every case:

```bash
cd ~/projects/bloodpomp &&
  if [ -d .engine/bloodshot/.toolchain ] &&
    [ "$(git -C .engine/bloodshot rev-parse HEAD)" = "$(sed -n 's/^PIN=//p' film)" ]
  then echo "engine ready"; else ./film setup; fi
```

This runs `./film setup` when the engine is missing or the pin changed.

## 2. Follow the guide

Read `~/projects/bloodpomp/.agents/skills/explainer-film/SKILL.md` and follow
it. Run everything from `~/projects/bloodpomp`. `films/`, `kit/` and `./film`
are relative to that folder; the guide's `references/` links are relative to
the guide's own folder.
