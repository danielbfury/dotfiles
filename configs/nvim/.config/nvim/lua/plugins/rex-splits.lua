-- smart-splits v3 + smart-splits-backend-rex: <C-h/j/k/l> move between Neovim
-- windows and Rex panes as one grid. Active only inside a Rex pane (and never
-- inside herdr). Everywhere else AstroNvim's mrjones2014/smart-splits.nvim (v1,
-- pinned in lazy-lock.json) keeps working unchanged; see herdr-splits.lua.
local in_rex = (vim.env.REX_BLOCK ~= nil or vim.env.REX_SESSION ~= nil) and vim.env.HERDR_ENV ~= "1"
-- A bare `rex` on PATH can be another program (/opt/homebrew/bin/rex), so use Rex's own CLI.
local rex_bin = vim.env.REX_BIN_DIR and (vim.env.REX_BIN_DIR .. "/rex") or "rex"

return {
  {
    "smart-splits-nvim/smart-splits.nvim",
    name = "smart-splits-v3.nvim", -- distinct from AstroNvim's v1 "smart-splits.nvim"
    version = "^3.0.0",
    cond = in_rex,
    event = "VeryLazy",
    dependencies = {
      { "rawnly/smart-splits-backend-rex", cond = in_rex, opts = { bin = rex_bin } },
    },
    opts = {
      ignored_filetypes = { "nofile", "quickfix", "qf", "prompt" },
      ignored_buftypes = { "nofile" },
      mux = { backend = "smart-splits-backend-rex" },
    },
    keys = {
      { "<C-h>", function() require("smart-splits").move_cursor_left() end, desc = "Move to left split" },
      { "<C-j>", function() require("smart-splits").move_cursor_down() end, desc = "Move to below split" },
      { "<C-k>", function() require("smart-splits").move_cursor_up() end, desc = "Move to above split" },
      { "<C-l>", function() require("smart-splits").move_cursor_right() end, desc = "Move to right split" },
    },
  },
}
