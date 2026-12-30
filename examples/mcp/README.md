# The rooms program in MCP clients

Every client starts the same command: `npx -y @r0computer/rooms mcp` (Node 20 or later).

- Claude Code: `claude mcp add rooms -- npx -y @r0computer/rooms mcp`
- Claude Desktop, `claude_desktop_config.json`: see `claude-desktop.json`
- Cursor, `.cursor/mcp.json`: see `cursor.json`
- VS Code, `.vscode/mcp.json`: see `vscode.json`
- Codex, `~/.codex/config.toml`: see `codex.toml`
- Gemini CLI, `.gemini/settings.json`: see `gemini.json`
- Goose, `~/.config/goose/config.yaml`: see `goose.yaml`

Without a program (browser, phone): the remote server `https://app.r0.computer/api/rooms/mcp` (reads, and sends a
guest that lives in the house).
