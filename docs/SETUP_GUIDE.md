# Cursor Autopilot — Setup Guide

## 1. Overview

Cursor Autopilot sends your AI chat responses to external channels (Telegram, Email, Feishu) and lets you reply to continue or redirect the coding session. All configuration lives in VS Code settings — no files are created in your repository.

## 2. Prerequisites

- Node.js >= 18 LTS
- VS Code or Cursor >= 1.99
- python3 (required by the companion send script)
- A Telegram Bot token + chat ID, or Email/Feishu credentials

## 3. Installation

### Marketplace

Search for **Cursor Autopilot** in the Extensions panel (`Ctrl/Cmd+Shift+X`) and click Install.

### Manual

```bash
git clone https://github.com/heyzgj/cursor-autopilot
cd cursor-autopilot
npm install
npm run compile
npx vsce package
code --install-extension cursor-autopilot-*.vsix
```

Restart Cursor to activate.

## 4. Configuration

All settings are configured through **VS Code Settings** (`Cmd+,` or `Ctrl+,`). Search for `autopilot`.

### 4.1. Telegram

1. Create a bot via `@BotFather` on Telegram and save the token.
2. Get your chat ID from `@userinfobot`.
3. In VS Code Settings, set:

```jsonc
{
  "autopilot.enabled": true,
  "autopilot.adapters": ["telegram"],
  "autopilot.telegram.token": "YOUR_BOT_TOKEN",
  "autopilot.telegram.chatId": "YOUR_CHAT_ID"
}
```

#### Per-Workspace Bots

To use different Telegram bots for different projects, set the token and chatId in **Workspace** settings (Settings > Workspace tab). Each Cursor window reads its own workspace-scoped settings independently.

### 4.2. Email

```jsonc
{
  "autopilot.adapters": ["email"],
  "autopilot.email.host": "smtp.gmail.com",
  "autopilot.email.port": 587,
  "autopilot.email.secure": false,
  "autopilot.email.user": "your-email@gmail.com",
  "autopilot.email.pass": "your-app-password",
  "autopilot.email.to": "recipient@example.com"
}
```

For Gmail, enable 2FA and create an app password.

### 4.3. Feishu

```jsonc
{
  "autopilot.adapters": ["feishu"],
  "autopilot.feishu.appId": "cli_XXXXXX",
  "autopilot.feishu.appSecret": "your_app_secret_here",
  "autopilot.feishu.useWebhook": false
}
```

1. Create an app on the [Feishu Developer Platform](https://open.feishu.cn/).
2. Grant bot permissions: `im:message`, `im:message.group_at_msg`, `im:message.p2p_msg`.
3. Enable event subscription with Long Connection Mode. Subscribe to `im.message.receive_v1`.

### 4.4. Cursor Rule

The extension automatically manages a Cursor rule at `~/.cursor/rules/after_each_chat.mdc`. This rule instructs the AI agent to send its full response to Telegram at the end of each chat turn. It is created/updated on extension activation — no manual setup required.

## 5. Architecture

### Files Managed by the Extension

All in the user home directory (never in the repo):

| File | Purpose |
| --- | --- |
| `~/.cursor/rules/after_each_chat.mdc` | Cursor rule for end-of-turn Telegram sends |
| `~/.cursor-autopilot/telegram-send.sh` | Companion script: splits messages, sends to Telegram |
| `~/.cursor-autopilot/outbox/` | Temporary message files |

The extension also injects `AUTOPILOT_TG_TOKEN` and `AUTOPILOT_TG_CHAT_ID` into the integrated terminal environment. Each Cursor window gets its own env vars, so different workspaces can use different Telegram bots without collisions.

### Message Flow

**Outbound (Cursor → Telegram):**
1. AI agent writes its full response to `~/.cursor-autopilot/outbox/{timestamp}.md`
2. Agent runs `telegram-send.sh` which reads `$AUTOPILOT_TG_TOKEN` and `$AUTOPILOT_TG_CHAT_ID` from the terminal environment, splits the message into <=4096-char chunks, and sends each to Telegram via the Bot API

**Inbound (Telegram → Cursor):**
1. Extension polls Telegram for messages via `node-telegram-bot-api`
2. Incoming messages are injected into the Cursor chat composer
3. Shorthand: `1` = Continue, `2` = Stop, anything else = verbatim instruction

### Directory Layout

```
cursor-autopilot/
├─ package.json
├─ src/
│  ├─ core/
│  │  ├─ store.ts        # Reads VS Code settings, manages rule + script + env vars
│  │  └─ inject.ts       # Injects text into Cursor chat composer
│  ├─ adapters/
│  │  ├─ telegram.ts     # Telegram inbound polling
│  │  ├─ email.ts        # Email adapter (inbound stub)
│  │  ├─ feishu.ts       # Feishu WebSocket inbound
│  │  └─ index.ts        # Adapter interface and registry
│  └─ extension.ts       # Extension entry point
└─ ...
```

## 6. Usage

1. **Start Chat**: Begin an AI chat session in Cursor.
2. **Receive Messages**: Get the full AI response on Telegram (split into multiple messages if long).
3. **Reply**: Type `1` to continue, `2` to stop, or any text as a custom instruction.
4. **AI Continues**: Your reply is injected into Cursor and the AI acts on it.

## 7. Troubleshooting

### General

- **Extension not active**: Restart Cursor. Check developer console (`F12`) for errors.
- **Messages not sent**: Verify `autopilot.telegram.token` and `autopilot.telegram.chatId` in settings. Ensure `autopilot.enabled` is `true`.
- **python3 not found**: The send script requires python3. Install it via your package manager.

### Telegram

- **Replies from desktop Telegram not working**: This is due to OS-level Enter key behavior. Use mobile Telegram or ensure Cursor is in the foreground.
- **Messages truncated**: The send script splits at 4096 characters. If chunks appear out of order, this may be a Telegram delivery timing issue — each chunk is prefixed with `[n/total]`.

### Feishu

- **"App not connected"**: Verify appId/appSecret, enable long connection mode in Feishu Developer Platform.
- **Cannot receive messages**: Check bot permissions, event subscriptions, and that the bot is added to the relevant chat.
