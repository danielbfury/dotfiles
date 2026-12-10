-- Custom Rex Agent Hub (replaces irfn/rex-agents).
-- Actions:
--   agents_modal    Floating switcher + quotas modal (rex.session.new_layer)
--   agents_waiting  Jump straight to waiting agent, or open filtered modal
--   agents_sidebar  Toggle global persistent chromeless Ghostty sidebar window
--   agents_refresh  Force immediate daemon refresh (agents + codexbar quotas)

local M = {}

local SHELL = "com.superlogical.terminal.shell"
local MODAL_LABEL = "agent-switcher"

local function exists(path)
  local f = path and io.open(path, "r")
  if f then
    f:close()
    return true
  end
  return false
end

local function find_hub_bin(configured)
  local home = os.getenv("HOME") or ""
  local candidates = {
    configured or false,
    home .. "/.local/bin/rex-agent-hub",
    home .. "/projects/dotfiles/configs/scripts/.local/bin/rex-agent-hub",
  }
  for _, p in ipairs(candidates) do
    if p and exists(p) then
      return p
    end
  end
  return "rex-agent-hub"
end

local function open_modal(hub_bin, subcmd)
  local _, err = rex.session.new_layer({
    bounds = { 0.14, 0.12, 0.72, 0.72 },
    focus = true,
    layout = {
      block = {
        flavor = SHELL,
        label = MODAL_LABEL,
        options = { command = { hub_bin, subcmd } },
      },
    },
  })
  if err ~= nil then
    error(err, 0)
  end
end

function M.setup(opts)
  opts = opts or {}
  local hub_bin = find_hub_bin(opts.bin)

  -- Ensure background collector daemon is running on reload.
  pcall(function()
    rex.exec.start({ hub_bin, "ensure-daemon" }, { detach = true, stdout = false, stderr = false })
  end)

  rex.action({
    name = "agents_modal",
    title = "Agent Hub Switcher",
    description = "Open the floating modal switcher for agents and 5h/7d/30d limits.",
    run = function()
      open_modal(hub_bin, "modal")
    end,
  })

  rex.action({
    name = "agents_waiting",
    title = "Go to Waiting Agent",
    description = "Jump directly to the waiting agent, or pick from the floating modal.",
    run = function()
      local r = rex.exec({ hub_bin, "jump-waiting" }, { timeout = 5 })
      if r and r.ok then
        return
      end
      open_modal(hub_bin, "waiting")
    end,
  })

  rex.action({
    name = "agents_sidebar",
    title = "Toggle Global Agents Sidebar",
    description = "Toggle the persistent global agents & limits sidebar window.",
    run = function()
      local _, err = rex.exec.start({ hub_bin, "sidebar-toggle" }, { detach = true, stdout = false, stderr = false })
      if err ~= nil then
        error(err, 0)
      end
    end,
  })

  rex.action({
    name = "agents_refresh",
    title = "Refresh Agent Hub & Quotas",
    description = "Trigger an immediate agent and quota refresh.",
    run = function()
      rex.exec.start({ hub_bin, "refresh" }, { detach = true, stdout = false, stderr = false })
    end,
  })

  if opts.modal_key then
    rex.bind(opts.modal_key, "agents_modal")
  end
  if opts.modal_prefix_key then
    rex.bind(opts.modal_prefix_key, "agents_modal")
  end
  if opts.waiting_key then
    rex.bind(opts.waiting_key, "agents_waiting")
  end
  if opts.sidebar_key then
    rex.bind(opts.sidebar_key, "agents_sidebar")
  end
  if opts.sidebar_prefix_key then
    rex.bind(opts.sidebar_prefix_key, "agents_sidebar")
  end
end

return M
