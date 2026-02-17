<p align="center">
  <img src="./autopilot.png" alt="Cursor Autopilot Logo">
</p>
<p align="center">Remote control your Cursor AI coding sessions via Telegram, Gmail, and Feishu.</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=heyzgj.cursor-autopilot">
    <img src="https://img.shields.io/visual-studio-marketplace/v/heyzgj.cursor-autopilot?label=VS%20Code&color=blue&logo=visual-studio-code&logoColor=white" alt="VS Code Marketplace Version">
  </a>
  <a href="https://open-vsx.org/extension/heyzgj/cursor-autopilot">
    <img src="https://img.shields.io/static/v1?label=Open%20VSX&message=Cursor%20Autopilot&color=blue&style=flat-square&logo=visual-studio-code&logoColor=white" alt="Open VSX">
  </a>
</p>

<p align="center">
  <img src="./.assets/demo_gif.gif" width="720" alt="Cursor Autopilot demo" />
</p>

## Overview

Cursor Autopilot sends your full AI chat responses to Telegram (or Email/Feishu), and lets you reply from your phone to continue or redirect the coding session. Zero files are created in your repository — all configuration lives in VS Code settings and the user home directory.

## Installation

### Marketplace (Recommended)

| Step | Action |
| --- | --- |
| 1 | Open Cursor |
| 2 | Search for **Cursor Autopilot** in Extensions (`Ctrl/Cmd+Shift+X`) |
| 3 | Click **Install** |
| 4 | Open any project folder |
| 5 | Configure your adapter via **Settings > search "autopilot"** |

### Manual Installation

```bash
git clone https://github.com/heyzgj/cursor-autopilot
cd cursor-autopilot
npm install
npm run compile
npx vsce package
code --install-extension cursor-autopilot-*.vsix
```

Restart Cursor to activate.

## Configuration

All configuration is done through **VS Code Settings** (no config files in your repo).

Open Settings (`Cmd+,`) and search for `autopilot`, or edit `settings.json` directly:

```jsonc
{
  "autopilot.enabled": true,
  "autopilot.adapters": ["telegram"],
  "autopilot.telegram.token": "123456:ABC-DEF...",
  "autopilot.telegram.chatId": "987654321"
}
```

### Per-Workspace Bots

Each Cursor window can have its own Telegram bot. Set adapter credentials in **Workspace** settings (Settings > Workspace tab) to override user-level defaults. This means different projects can notify different Telegram chats.

### Telegram Setup

1. Create a bot via `@BotFather` on Telegram — save the token.
2. Get your chat ID from `@userinfobot`.
3. Set `autopilot.telegram.token` and `autopilot.telegram.chatId` in VS Code settings.

### Email / Feishu

See the [Setup Guide](docs/SETUP_GUIDE.md) for Email and Feishu configuration.

## How It Works

**Outbound (Cursor → Telegram):** At the end of each AI chat turn, the agent writes its full response to `~/.cursor-autopilot/outbox/` and runs a companion script (`telegram-send.sh`) that splits the message into 4096-character chunks and sends them to Telegram. Credentials are injected as terminal environment variables (`$AUTOPILOT_TG_TOKEN`, `$AUTOPILOT_TG_CHAT_ID`) — each Cursor window gets its own isolated set, so different workspaces can use different bots with no collisions.

**Inbound (Telegram → Cursor):** The extension polls Telegram for replies and injects them into the Cursor chat composer:
- `1` = Continue
- `2` = Stop
- Any other text = custom instruction sent directly to the AI

### What Gets Created

The extension manages these files in your home directory (never in the repo):

| File | Purpose |
| --- | --- |
| `~/.cursor/rules/after_each_chat.mdc` | Cursor rule instructing the agent to send responses to Telegram |
| `~/.cursor-autopilot/telegram-send.sh` | Companion script for chunked message sending |
| `~/.cursor-autopilot/outbox/` | Temporary message files (written by agent, read by script) |

The extension also sets `AUTOPILOT_TG_TOKEN` and `AUTOPILOT_TG_CHAT_ID` environment variables in the integrated terminal for the current window.

## Testing

Open Command Palette (`Cmd+Shift+P`) and run **Inject text into Cursor Chat** to test the injection mechanism.

## Documentation

See the [Setup Guide](docs/SETUP_GUIDE.md) for detailed setup, adapter configuration, and troubleshooting.

## Support

Open an issue on [GitHub](https://github.com/heyzgj/cursor-autopilot/issues) for bugs or feature requests.

## Contributing

We welcome contributions. Please open a GitHub issue to discuss your ideas before submitting pull requests.

## License

MIT — see [LICENSE](LICENSE).
