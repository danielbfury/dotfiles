# Ansible Installation and Setup

Ansible is used to automate the installation of packages and configuration for macOS, Ubuntu/WSL, Omarchy, and other Arch-based distros (Arch, CachyOS, Manjaro, etc.).

## Prerequisites

Install Ansible and its dependencies:

```bash
make install_ansible
# or
./ansible/install_ansible.sh
```

## Usage

Run the full installation from the project root:

```bash
make install
```

This runs the main Ansible playbook with `--ask-become-pass` (sudo) and `--ask-vault-pass` (encrypted secrets like SSH keys).

### Available Make Targets

| Target | Description |
|---|---|
| `make install` | Full installation (all tasks) |
| `make dotfiles` | Install dotfiles configurations |
| `make packages` | Install OS-specific packages |
| `make stow` | Run stow for all configs |
| `make env` | Copy `.env` file (requires vault password) |
| `make ssh` | Setup SSH configurations (requires vault password) |
| `make git` | Setup Git configurations (requires vault password) |
| `make ghostty` | Install Ghostty terminal |
| `make homebrew` | Install Homebrew and packages |
| `make tmux` | Install tmux plugins |
| `make check` | Syntax check the playbook |
| `make install-verbose` | Full install with verbose output |
| `make install-dry` | Dry run (no changes) |

## What Gets Installed

### All Platforms

- **SSH keys and config** (vault-encrypted)
- **Git configs** (personal, work, work2, work3)
- **Rust** via rustup
- **TPM** (Tmux Plugin Manager) + tmux plugins
- **Stow** symlinks all configs from `configs/` to `$HOME`
- **Zsh** shell configuration

### Ubuntu / WSL

**System packages (apt):** wl-clipboard, zsh, ffmpeg, unzip, zip, stow, mpv, make, parallel, tmux

**Homebrew packages:** fzf, git-delta, lazygit, neovim, opencode-v2, ripgrep, tlrc, yazi

**Other:** VS Code, Ghostty (clayrisser OBS apt repo), Rust

### Omarchy

Omarchy is detected via `/usr/share/omarchy/version` and uses `packages-omarchy.yaml` (no Linuxbrew, skipping packages already in `omarchy-base.packages`):

**System packages (pacman):** git-delta, parallel, rclone, stow, yazi, zsh, 7zip, tuicr, himalaya, python-pipx, clang

**Omarchy repo / native scripts:** Foot (`omarchy-default-terminal foot`, keeping Omarchy's default), VS Code (`visual-studio-code-bin` + `gnome-libsecret` `argv.json`), OpenCode (`omarchy-install-ai-cli opencode`)

**Runtimes:** Node.js, Bun, and Rust via `omarchy-install-dev-env` (`mise` / `rustup`)

**Other:** `gogcli-bin` (AUR prebuilt binary), `terminal-browser`

### Arch (Arch, CachyOS, Manjaro, ...)

**System packages (pacman):** base-devel, git, ghostty, xdg-utils

**Homebrew packages:** same list as Ubuntu

**Other:** VS Code (`visual-studio-code-bin` from the AUR), Rust

Ghostty comes from the official `extra` repo, so no AUR build is needed. It is also
registered as the default `x-scheme-handler/terminal` handler via `xdg-mime`.

### macOS

Most packages are installed via Homebrew, including:

**Formulae:** neovim, fzf, git-delta, lazygit, tmux, ripgrep, tlrc, yazi, opencode-v2, k9s, go, gh, and more

**Cask apps:** Docker, Firefox, Ghostty, Zen, Raycast, OmniWM, and more

**Outside Homebrew (Apple silicon only):** Bloodshot (official installer, dev channel until a stable release after 0.1.1), Isocast (official DMG, with its CLI linked into `~/.local/bin`), Baku (official installer, stable channel, includes Blender)

See `packages-macos.yaml` for the full list.

## Playbook Structure

```
ansible/
  main.yaml              # Entry point - runs all tasks
  packages-ubuntu.yaml   # Ubuntu/WSL specific packages
  packages-omarchy.yaml  # Omarchy specific packages (native pacman, [omarchy] repo, mise)
  packages-arch.yaml     # Non-Omarchy Arch-based specific packages
  packages-macos.yaml    # macOS specific packages (uses geerlingguy.mac role)
  tasks/
    env.yaml             # .env file (vault-encrypted)
    ssh.yaml             # SSH keys and config
    git.yaml             # Git configurations
    rust.yaml            # Rust toolchain
    tmux.yaml            # TPM (Tmux Plugin Manager)
    homebrew.yaml        # Linuxbrew + CLI packages
    vscode.yaml          # VS Code via apt repo
    vscode_arch.yaml     # VS Code via AUR (visual-studio-code-bin)
    ghostty_arch.yaml    # Ghostty via pacman (extra repo)
    ghostty_ubuntu.yaml  # Ghostty via clayrisser OBS apt repo
    ...
```

## Tags

All tasks are tagged with `install` and `dotfiles`. Specific tags:

| Tag | What it covers |
|---|---|
| `dotfiles` | All configuration tasks |
| `packages` | apt and brew package installation |
| `homebrew` | Homebrew setup and packages |
| `env` | .env file |
| `ssh` | SSH keys and config |
| `git` | Git configurations |
| `tmux` | TPM and tmux plugins |
| `stow` | Stow symlink step |
| `ghostty` | Ghostty terminal |
| `rust` | Rust toolchain |
| `vscode` | VS Code |
| `bloodshot` | Bloodshot CLI (macOS) |
| `isocast` | Isocast app and CLI link (macOS) |
| `baku` | Baku CLI, `ba` (macOS) |

Run a specific tag: `cd ansible && ansible-playbook main.yaml --tags <tag>`

## Troubleshooting

If brew commands fail on macOS, run `brew doctor` to diagnose issues.
