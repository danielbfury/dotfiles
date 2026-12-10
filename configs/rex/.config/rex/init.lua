rex.bind("shift+left", "client.tab.previous")
rex.bind("shift+right", "client.tab.next")

-- Herdr / tmux-style Ctrl+A prefix bindings (alongside Rex's native Cmd defaults).
rex.bind("ctrl+a>ctrl+a", "pane.send_key", { key = "ctrl+a" })

-- Panes
rex.bind("ctrl+a>v", "pane.split.right")
rex.bind("ctrl+a>-", "pane.split.down")
rex.bind("ctrl+a>x", "pane.close")
rex.bind("ctrl+a>z", "pane.zoom")
rex.bind("ctrl+a>shift+p", "pane.rename")
rex.bind("ctrl+a>h", "pane.focus.left")
rex.bind("ctrl+a>j", "pane.focus.down")
rex.bind("ctrl+a>k", "pane.focus.up")
rex.bind("ctrl+a>l", "pane.focus.right")

-- Tabs
rex.bind("ctrl+a>c", "client.tab.new")
rex.bind("ctrl+a>shift+x", "client.tab.close")
rex.bind("ctrl+a>shift+t", "client.tab.rename")
rex.bind("ctrl+a>p", "client.tab.previous")
rex.bind("ctrl+a>n", "client.tab.next")
for i = 1, 9 do
  rex.bind("ctrl+a>" .. i, "client.tab.goto", { index = i })
end

-- Sessions (equivalent to herdr workspaces)
rex.bind("ctrl+a>shift+n", "session.new")
rex.bind("ctrl+a>shift+d", "session.close")
rex.bind("ctrl+a>shift+w", "session.rename")
rex.bind("ctrl+a>w", "session.switch")
rex.bind("ctrl+a>shift+s", "session.switch")

-- UI / Config
rex.bind("ctrl+a>b", "client.sidebar.toggle")
rex.bind("ctrl+a>g", "pane.go_to")
rex.bind("ctrl+a>s", "client.settings")
rex.bind("ctrl+a>shift+r", "client.config.reload")

-- Custom Rex Agent Hub (floating modal switcher, waiting jump, global Ghostty sidebar, quotas).
-- Shift+Cmd+A / Ctrl+A a: floating modal switcher + limits
-- Cmd+E: jump to waiting agent (or waiting modal)
-- Ctrl+Cmd+A / Ctrl+A Shift+A: toggle global persistent sidebar window
do
  local path = os.getenv("HOME") .. "/.config/rex/lua/agent_hub.lua"
  local ok, err = pcall(function()
    dofile(path).setup({
      modal_key = "shift+cmd+a",
      modal_prefix_key = "ctrl+a>a",
      waiting_key = "cmd+e",
      sidebar_key = "ctrl+cmd+a",
      sidebar_prefix_key = "ctrl+a>shift+a",
    })
  end)
  if not ok then
    rex.log("warn", "agent_hub not loaded: " .. tostring(err))
  end
end

-- smart-splits (https://github.com/rawnly/smart-splits-backend-rex), "Without the Rex module" variant.
-- Ctrl+h/j/k/l: when Neovim is in front the key falls through to it (smart-splits hands off to Rex
-- at the edge); in any other pane Rex focuses the pane in that direction.
-- No alt/option bindings on purpose (the window manager uses Option).
local function is_vim(ctx)
  local proc = rex.block.call("com.superlogical.terminal", "process", { block_id = ctx.block_id })
  local fg = proc and proc.foreground
  if not fg then
    return false
  end
  -- `name` is not always the executable's name, so check `argv0` too
  for _, s in ipairs({ fg.name or "", (fg.argv0 or ""):match("[^/]*$") }) do
    if s:match("^n?vim") then
      return true
    end
  end
  return false
end

for key, direction in pairs({ h = "left", j = "down", k = "up", l = "right" }) do
  rex.bind("ctrl+" .. key, function(ctx)
    if is_vim(ctx) then
      return false
    end
    rex.session.focus_direction({ direction = direction })
    return true
  end)
end
