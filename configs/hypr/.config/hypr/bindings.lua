-- Keep only your personal keybinding overrides here. Add new bindings with
-- o.bind or replace defaults with o.rebind.

-- See current bindings and descriptions:
--   omarchy menu keybindings --print

-- To disable every Omarchy default binding, set this in
-- ~/.config/hypr/hyprland.lua before require("default.hypr.omarchy"), then add
-- only the bindings you want below:
--   omarchy_default_bindings = false

-- To disable only the preinstalled app/webapp bindings, set this in the same
-- place in ~/.config/hypr/hyprland.lua:
--   omarchy_preinstalled_bindings = false

-- Add a new binding. xdg-terminal-exec opens the default terminal.
-- o.bind("SUPER + SHIFT + R", "SSH", "xdg-terminal-exec -e ssh your-server")

-- Change an existing binding. o.rebind takes the same arguments as o.bind.
-- This example replaces the default file manager with Flea.
-- o.rebind("SUPER + SHIFT + F", "File manager", { launch = "flea" })

-- Disable a default binding without replacing it.
-- hl.unbind("SUPER + SHIFT + B")

-- Logitech MX Keys examples:
-- o.bind("SUPER + H", nil, "voxtype record toggle")
-- o.bind("SUPER + PERIOD", nil, { panel = "omarchy.emojis" })

-- OmniWM-style ALT window & workspace bindings (alongside Omarchy SUPER defaults).
o.bind("ALT + H", "Focus on left window", hl.dsp.focus({ direction = "l" }))
o.bind("ALT + J", "Focus on below window", hl.dsp.focus({ direction = "d" }))
o.bind("ALT + K", "Focus on above window", hl.dsp.focus({ direction = "u" }))
o.bind("ALT + L", "Focus on right window", hl.dsp.focus({ direction = "r" }))

o.bind("ALT + SHIFT + H", "Swap window to the left", hl.dsp.window.swap({ direction = "l" }))
o.bind("ALT + SHIFT + J", "Swap window down", hl.dsp.window.swap({ direction = "d" }))
o.bind("ALT + SHIFT + K", "Swap window up", hl.dsp.window.swap({ direction = "u" }))
o.bind("ALT + SHIFT + L", "Swap window to the right", hl.dsp.window.swap({ direction = "r" }))

for workspace = 1, 9 do
  local key = "code:" .. tostring(workspace + 9)
  o.bind("ALT + " .. key, "Switch to workspace " .. workspace, o.workspaces.focus(workspace))
  o.bind("ALT + SHIFT + " .. key, "Move window to workspace " .. workspace, o.workspaces.move_window(workspace))
end

o.bind("ALT + SHIFT + F", "Maximize window", hl.dsp.window.fullscreen({ mode = "maximized" }))

-- Herdr-style modal resize mode (ALT + R -> h/j/k/l or arrows, Esc/Enter/q/ALT+R to exit).
local resize_border_color = "rgba(e0af68ee)"
local saved_borders = nil

local function set_resize_border(active)
  if active then
    if saved_borders == nil then
      saved_borders = {
        active = hl.get_config("general.col.active_border"),
        group_active = hl.get_config("group.col.border_active"),
      }
    end
    hl.config({
      general = { col = { active_border = resize_border_color } },
      group = { col = { border_active = resize_border_color } },
    })
  elseif saved_borders ~= nil then
    hl.config({
      general = { col = { active_border = saved_borders.active } },
      group = { col = { border_active = saved_borders.group_active } },
    })
    saved_borders = nil
  end
end

hl.on("keybinds.submap", function()
  set_resize_border(hl.get_current_submap() == "resize")
end)

o.bind("ALT + R", "Resize window mode", hl.dsp.submap("resize"))

hl.define_submap("resize", function()
  local step, big = 40, 120
  local opts = { repeating = true }

  hl.bind("H", hl.dsp.window.resize({ x = -step, y = 0, relative = true }), opts)
  hl.bind("L", hl.dsp.window.resize({ x = step, y = 0, relative = true }), opts)
  hl.bind("K", hl.dsp.window.resize({ x = 0, y = -step, relative = true }), opts)
  hl.bind("J", hl.dsp.window.resize({ x = 0, y = step, relative = true }), opts)

  hl.bind("LEFT", hl.dsp.window.resize({ x = -step, y = 0, relative = true }), opts)
  hl.bind("RIGHT", hl.dsp.window.resize({ x = step, y = 0, relative = true }), opts)
  hl.bind("UP", hl.dsp.window.resize({ x = 0, y = -step, relative = true }), opts)
  hl.bind("DOWN", hl.dsp.window.resize({ x = 0, y = step, relative = true }), opts)

  hl.bind("SHIFT + H", hl.dsp.window.resize({ x = -big, y = 0, relative = true }), opts)
  hl.bind("SHIFT + L", hl.dsp.window.resize({ x = big, y = 0, relative = true }), opts)
  hl.bind("SHIFT + K", hl.dsp.window.resize({ x = 0, y = -big, relative = true }), opts)
  hl.bind("SHIFT + J", hl.dsp.window.resize({ x = 0, y = big, relative = true }), opts)

  hl.bind("SHIFT + LEFT", hl.dsp.window.resize({ x = -big, y = 0, relative = true }), opts)
  hl.bind("SHIFT + RIGHT", hl.dsp.window.resize({ x = big, y = 0, relative = true }), opts)
  hl.bind("SHIFT + UP", hl.dsp.window.resize({ x = 0, y = -big, relative = true }), opts)
  hl.bind("SHIFT + DOWN", hl.dsp.window.resize({ x = 0, y = big, relative = true }), opts)

  hl.bind("Escape", hl.dsp.submap("reset"))
  hl.bind("Return", hl.dsp.submap("reset"))
  hl.bind("Q", hl.dsp.submap("reset"))
  hl.bind("ALT + R", hl.dsp.submap("reset"))
end)
