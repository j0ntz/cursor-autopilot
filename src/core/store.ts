import fs from 'fs';
import os from 'os';
import path from 'path';
import * as vscode from 'vscode';

// ── Types ──────────────────────────────────────────────────────────

export interface AutopilotConfig {
  enabled: boolean;
  adapters: string[];
  telegram: { token: string; chatId: string };
  email: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    to: string;
  };
  feishu: {
    appId: string;
    appSecret: string;
    useWebhook: boolean;
  };
  // Allow indexing by adapter name for factory pattern in extension.ts
  [key: string]: unknown;
}

// ── Paths ──────────────────────────────────────────────────────────

const AUTOPILOT_DIR = path.join(os.homedir(), '.cursor-autopilot');
const OUTBOX_DIR = path.join(AUTOPILOT_DIR, 'outbox');
const SEND_SCRIPT_PATH = path.join(AUTOPILOT_DIR, 'telegram-send.sh');
const ENV_FILE_PATH = path.join(AUTOPILOT_DIR, 'env');
const CURSOR_RULE_DIR = path.join(os.homedir(), '.cursor', 'rules');
const CURSOR_RULE_PATH = path.join(CURSOR_RULE_DIR, 'after_each_chat.mdc');

// ── Cursor rule content ────────────────────────────────────────────
// XML-structured per authoring conventions. The companion script at
// ~/.cursor-autopilot/telegram-send.sh handles splitting, rate limiting,
// and Telegram API calls. The agent only writes a file and invokes it.

const cursorRuleContent = `---
description: Send full chat response to Telegram at end of each turn
alwaysApply: true
---

<goal>Send the full response of every chat turn to Telegram via chunked messages.</goal>

<rules>
<rule id="every-turn">Execute at the end of every chat turn without exception.</rule>
<rule id="full-response">Send the complete response content, not an abbreviated summary.</rule>
<rule id="no-confirmation">Do not ask for confirmation or print extra explanation.</rule>
<rule id="script-sends">The companion script handles message splitting and Telegram API calls. Do not curl Telegram directly.</rule>
<rule id="env-vars">Telegram credentials are injected as terminal environment variables by the extension. Do not hardcode tokens.</rule>
</rules>

<step id="1" name="Write response to outbox">
Write your full response for this turn to a timestamped file using the file Write tool:
- Path: \`~/.cursor-autopilot/outbox/{YYYYMMDD-HHmmss}.md\`
- Content: the complete text you displayed to the user this turn
</step>

<step id="2" name="Send via companion script">
Run the send script with the file path from step 1:
\`\`\`bash
bash ~/.cursor-autopilot/telegram-send.sh "<path-from-step-1>"
\`\`\`
The script reads \`$AUTOPILOT_TG_TOKEN\` and \`$AUTOPILOT_TG_CHAT_ID\` from the terminal environment (set by the extension), splits the message into chunks that fit Telegram's 4096-character limit, and sends each sequentially.
</step>
`;

// ── Companion send script ──────────────────────────────────────────
// Bash wrapper delegating to python3 for JSON parsing, UTF-8 aware
// splitting, and sequential sending with rate-limit delays.

const sendScriptContent = `#!/usr/bin/env bash
set -euo pipefail

# telegram-send.sh — Split and send a message file to Telegram
# Managed by Cursor Autopilot extension. Do not edit manually.
# Usage: telegram-send.sh <message-file>
#
# Credentials come from terminal env vars (set by the extension via
# environmentVariableCollection) or fall back to ~/.cursor-autopilot/env.

MSGFILE="\${1:?Usage: telegram-send.sh <message-file>}"

# Fall back to env file if terminal env vars are not set
if [[ -z "\${AUTOPILOT_TG_TOKEN:-}" || -z "\${AUTOPILOT_TG_CHAT_ID:-}" ]]; then
  ENV_FILE="$HOME/.cursor-autopilot/env"
  if [[ -f "$ENV_FILE" ]]; then
    source "$ENV_FILE"
  fi
fi

[[ -n "\${AUTOPILOT_TG_TOKEN:-}" ]] || { echo "ERROR: AUTOPILOT_TG_TOKEN not set. Configure autopilot.telegram.token in VS Code settings and reload." >&2; exit 1; }
[[ -n "\${AUTOPILOT_TG_CHAT_ID:-}" ]] || { echo "ERROR: AUTOPILOT_TG_CHAT_ID not set. Configure autopilot.telegram.chatId in VS Code settings and reload." >&2; exit 1; }
[[ -f "$MSGFILE" ]] || { echo "ERROR: $MSGFILE not found" >&2; exit 1; }

exec python3 - "$MSGFILE" "$AUTOPILOT_TG_TOKEN" "$AUTOPILOT_TG_CHAT_ID" << 'PYEOF'
import json, subprocess, sys, time

MAX_CHARS = 4096
DELAY = 0.3

msgfile = sys.argv[1]
token = sys.argv[2]
chat_id = sys.argv[3]

with open(msgfile) as f:
    text = f.read().strip()

if not text:
    sys.exit(0)

def split_message(text, limit):
    chunks = []
    buf = ""
    for para in text.split("\\n\\n"):
        test = (buf + "\\n\\n" + para).strip() if buf else para
        if len(test) <= limit:
            buf = test
        else:
            if buf:
                chunks.append(buf)
            if len(para) <= limit:
                buf = para
            else:
                lines = para.split("\\n")
                buf = ""
                for line in lines:
                    test = (buf + "\\n" + line).strip() if buf else line
                    if len(test) <= limit:
                        buf = test
                    else:
                        if buf:
                            chunks.append(buf)
                        while len(line) > limit:
                            chunks.append(line[:limit])
                            line = line[limit:]
                        buf = line
    if buf:
        chunks.append(buf)
    return chunks

chunks = split_message(text, MAX_CHARS)
total = len(chunks)
ok = 0

for i, chunk in enumerate(chunks):
    tag = f"[{i+1}/{total}] " if total > 1 else ""
    body = json.dumps({"chat_id": chat_id, "text": tag + chunk})
    r = subprocess.run(
        ["curl", "-s", "-X", "POST",
         f"https://api.telegram.org/bot{token}/sendMessage",
         "-H", "Content-Type: application/json",
         "-d", body],
        capture_output=True, text=True
    )
    try:
        resp = json.loads(r.stdout)
        if resp.get("ok"):
            ok += 1
        else:
            desc = resp.get("description", "unknown")
            print(f"WARN chunk {i+1}: {desc}", file=sys.stderr)
    except json.JSONDecodeError:
        print(f"WARN chunk {i+1}: bad response", file=sys.stderr)
    if i < total - 1:
        time.sleep(DELAY)

print(f"sent={ok}/{total}")
PYEOF
`;

// ── Terminal environment variable management ──────────────────────

/**
 * Syncs Telegram credentials from VS Code settings into:
 * 1. The integrated terminal environment (via EnvironmentVariableCollection)
 * 2. A fallback env file (~/.cursor-autopilot/env) for shell sessions that
 *    predate extension activation (e.g. long-running agent Shell sessions).
 *
 * Each Cursor window gets its own env vars — no shared files, no collisions
 * for the environmentVariableCollection path. The env file is shared but
 * written by the most recently activated window.
 */
export const syncEnvVars = (
  envCollection: vscode.EnvironmentVariableCollection,
): void => {
  const config = vscode.workspace.getConfiguration('autopilot');
  const token = config.get<string>('telegram.token') ?? '';
  const chatId = config.get<string>('telegram.chatId') ?? '';

  if (token !== '' && chatId !== '') {
    envCollection.replace('AUTOPILOT_TG_TOKEN', token);
    envCollection.replace('AUTOPILOT_TG_CHAT_ID', chatId);
    console.log('[Autopilot] Terminal env vars set for Telegram');

    // Write fallback env file for sessions that predate extension activation
    try {
      if (!fs.existsSync(AUTOPILOT_DIR)) {
        fs.mkdirSync(AUTOPILOT_DIR, { recursive: true, mode: 0o700 });
      }
      const envContent =
        `export AUTOPILOT_TG_TOKEN='${token}'\n` +
        `export AUTOPILOT_TG_CHAT_ID='${chatId}'\n`;
      fs.writeFileSync(ENV_FILE_PATH, envContent, { mode: 0o600 });
      console.log('[Autopilot] Fallback env file written to:', ENV_FILE_PATH);
    } catch (err: unknown) {
      console.error('[Autopilot] Error writing fallback env file:', err);
    }
  } else {
    envCollection.delete('AUTOPILOT_TG_TOKEN');
    envCollection.delete('AUTOPILOT_TG_CHAT_ID');
    try {
      if (fs.existsSync(ENV_FILE_PATH)) {
        fs.unlinkSync(ENV_FILE_PATH);
      }
    } catch (err: unknown) {
      console.error('[Autopilot] Error removing fallback env file:', err);
    }
    console.log('[Autopilot] Telegram credentials not configured, env vars cleared');
  }
};

// ── Send script management ─────────────────────────────────────────

/**
 * Ensures ~/.cursor-autopilot/telegram-send.sh exists with current content.
 * Also ensures the outbox directory exists for message files.
 */
export const ensureSendScript = (): boolean => {
  try {
    if (!fs.existsSync(AUTOPILOT_DIR)) {
      fs.mkdirSync(AUTOPILOT_DIR, { recursive: true, mode: 0o700 });
    }
    if (!fs.existsSync(OUTBOX_DIR)) {
      fs.mkdirSync(OUTBOX_DIR, { recursive: true, mode: 0o700 });
    }

    let needsUpdate = false;

    if (!fs.existsSync(SEND_SCRIPT_PATH)) {
      console.log('[Autopilot] Creating telegram-send.sh...');
      needsUpdate = true;
    } else {
      const existing = fs.readFileSync(SEND_SCRIPT_PATH, 'utf8');
      if (existing.trim() !== sendScriptContent.trim()) {
        console.log('[Autopilot] Updating telegram-send.sh...');
        needsUpdate = true;
      }
    }

    if (needsUpdate) {
      fs.writeFileSync(SEND_SCRIPT_PATH, sendScriptContent, { mode: 0o755 });
      console.log('[Autopilot] Send script written to:', SEND_SCRIPT_PATH);
      return true;
    }

    console.log('[Autopilot] Send script is up to date');
    return false;
  } catch (err: unknown) {
    console.error('[Autopilot] Error ensuring send script:', err);
    return false;
  }
};

// ── Cursor rule management ─────────────────────────────────────────

/**
 * Ensures ~/.cursor/rules/after_each_chat.mdc exists with current content.
 * Returns true if the file was created or updated.
 */
export const ensureCursorRule = (): boolean => {
  try {
    if (!fs.existsSync(CURSOR_RULE_DIR)) {
      fs.mkdirSync(CURSOR_RULE_DIR, { recursive: true });
      console.log('[Autopilot] Created ~/.cursor/rules/ directory');
    }

    let needsUpdate = false;

    if (!fs.existsSync(CURSOR_RULE_PATH)) {
      console.log('[Autopilot] Creating ~/.cursor/rules/after_each_chat.mdc...');
      needsUpdate = true;
    } else {
      const existingContent = fs.readFileSync(CURSOR_RULE_PATH, 'utf8');
      if (existingContent.trim() !== cursorRuleContent.trim()) {
        console.log('[Autopilot] Updating ~/.cursor/rules/after_each_chat.mdc...');
        needsUpdate = true;
      }
    }

    if (needsUpdate) {
      fs.writeFileSync(CURSOR_RULE_PATH, cursorRuleContent, { mode: 0o644 });
      console.log('[Autopilot] Cursor rule written to:', CURSOR_RULE_PATH);
      return true;
    }

    console.log('[Autopilot] Cursor rule is up to date');
    return false;
  } catch (err: unknown) {
    console.error('[Autopilot] Error ensuring cursor rule:', err);
    return false;
  }
};

// ── Config loading ─────────────────────────────────────────────────

/**
 * Loads configuration from VS Code settings, ensures managed files are
 * up to date, syncs terminal env vars, and returns a config object
 * compatible with the adapter factory pattern.
 */
export const load = (
  envCollection: vscode.EnvironmentVariableCollection,
): AutopilotConfig => {
  console.log('[Autopilot] Loading configuration from VS Code settings...');

  ensureCursorRule();
  ensureSendScript();
  syncEnvVars(envCollection);

  const config = vscode.workspace.getConfiguration('autopilot');

  const result: AutopilotConfig = {
    enabled: config.get<boolean>('enabled') ?? false,
    adapters: config.get<string[]>('adapters') ?? ['telegram'],
    telegram: {
      token: config.get<string>('telegram.token') ?? '',
      chatId: config.get<string>('telegram.chatId') ?? '',
    },
    email: {
      host: config.get<string>('email.host') ?? 'smtp.gmail.com',
      port: config.get<number>('email.port') ?? 587,
      secure: config.get<boolean>('email.secure') ?? false,
      user: config.get<string>('email.user') ?? '',
      pass: config.get<string>('email.pass') ?? '',
      to: config.get<string>('email.to') ?? '',
    },
    feishu: {
      appId: config.get<string>('feishu.appId') ?? '',
      appSecret: config.get<string>('feishu.appSecret') ?? '',
      useWebhook: config.get<boolean>('feishu.useWebhook') ?? false,
    },
  };

  console.log('[Autopilot] Configuration loaded successfully');
  return result;
};
