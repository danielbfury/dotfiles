rex.bind("shift+left", "client.tab.previous")
rex.bind("shift+right", "client.tab.next")

-- rex-agents (https://github.com/irfn/rex-agents), installed by hand.
-- Shift+Cmd+A toggles the agents panel; Cmd+E jumps to the agent waiting on you.
do
  local path = os.getenv("HOME") .. "/.local/share/rex/plugins/irfn/rex-agents/lua/rex-agents/init.lua"
  local ok, err = pcall(function()
    dofile(path).setup{ panel_key = "shift+cmd+a", waiting_key = "cmd+e" }
  end)
  if not ok then
    rex.log("warn", "rex-agents not loaded: " .. tostring(err))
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
