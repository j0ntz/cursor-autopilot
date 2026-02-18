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
const SEND_SCRIPT_PATH = path.join(AUTOPILOT_DIR, 'telegram-send.py');
const ENV_FILE_PATH = path.join(AUTOPILOT_DIR, 'env');
const CURSOR_RULE_DIR = path.join(os.homedir(), '.cursor', 'rules');
const CURSOR_RULE_PATH = path.join(CURSOR_RULE_DIR, 'after_each_chat.mdc');

// ── Cursor rule content ────────────────────────────────────────────
// XML-structured per authoring conventions. The companion Python script at
// ~/.cursor-autopilot/telegram-send.py handles splitting, rate limiting,
// and Telegram API calls. The agent pipes its response via stdin.

const buildCursorRuleContent = (enabled: boolean): string => `---
description: Send full chat response to Telegram at end of each turn
alwaysApply: ${String(enabled)}
---

<goal>Send the full response of every chat turn to Telegram via chunked messages.</goal>

<rules>
<rule id="every-turn">Execute at the end of every chat turn without exception.</rule>
<rule id="full-response">Send the complete response content, not an abbreviated summary.</rule>
<rule id="no-confirmation">Do not ask for confirmation or print extra explanation.</rule>
<rule id="single-command">Send in a single Shell command. Do not write intermediate files, call date, or use multiple steps.</rule>
<rule id="no-extra-args">The script takes NO arguments. Pipe text via stdin. Do NOT pass file paths, workspace names, or any arguments.</rule>
</rules>

<step id="1" name="Pipe response to send script">
Pipe your full response to the send script via a heredoc in a single Shell command:
\`\`\`bash
python3 ~/.cursor-autopilot/telegram-send.py << 'ENDOFMSG'
<your complete response here>
ENDOFMSG
\`\`\`
The script reads stdin, splits the message into chunks that fit Telegram's 4096-character limit, and sends each sequentially. Credentials are resolved automatically. Do NOT write intermediate files, call date, or pass any arguments.
</step>
`;

// ── Companion send script ──────────────────────────────────────────
// Python script handling JSON parsing, UTF-8 aware splitting, and
// sequential sending with rate-limit delays.

const sendScriptContent = `#!/usr/bin/env python3
"""telegram-send.py — Read stdin and send to Telegram in chunks.

Managed by Cursor Autopilot extension. Do not edit manually.

Usage:
    echo "hello" | python3 telegram-send.py
    python3 telegram-send.py << 'EOF'
    message content
    EOF

Credentials come from env vars AUTOPILOT_TG_TOKEN / AUTOPILOT_TG_CHAT_ID,
or fall back to ~/.cursor-autopilot/env.
"""

import json, os, subprocess, sys, time

MAX_CHARS = 4096
DELAY = 0.3

def load_env_file():
    env_file = os.path.expanduser("~/.cursor-autopilot/env")
    if not os.path.exists(env_file):
        return
    with open(env_file) as f:
        for line in f:
            line = line.strip()
            if line.startswith("export "):
                line = line[7:]
            if "=" not in line:
                continue
            key, _, val = line.partition("=")
            os.environ[key.strip()] = val.strip().strip("'").strip('"')

token = os.environ.get("AUTOPILOT_TG_TOKEN", "")
chat_id = os.environ.get("AUTOPILOT_TG_CHAT_ID", "")

if not token or not chat_id:
    load_env_file()
    token = os.environ.get("AUTOPILOT_TG_TOKEN", "")
    chat_id = os.environ.get("AUTOPILOT_TG_CHAT_ID", "")

if not token:
    print("ERROR: AUTOPILOT_TG_TOKEN not set.", file=sys.stderr)
    sys.exit(1)
if not chat_id:
    print("ERROR: AUTOPILOT_TG_CHAT_ID not set.", file=sys.stderr)
    sys.exit(1)

text = sys.stdin.read().strip()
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
 * Ensures ~/.cursor-autopilot/telegram-send.py exists with current content.
 */
export const ensureSendScript = (): boolean => {
  try {
    if (!fs.existsSync(AUTOPILOT_DIR)) {
      fs.mkdirSync(AUTOPILOT_DIR, { recursive: true, mode: 0o700 });
    }

    let needsUpdate = false;

    if (!fs.existsSync(SEND_SCRIPT_PATH)) {
      console.log('[Autopilot] Creating telegram-send.py...');
      needsUpdate = true;
    } else {
      const existing = fs.readFileSync(SEND_SCRIPT_PATH, 'utf8');
      if (existing.trim() !== sendScriptContent.trim()) {
        console.log('[Autopilot] Updating telegram-send.py...');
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
 * The `enabled` parameter controls the `alwaysApply` frontmatter flag —
 * when false the rule still exists on disk but Cursor will not apply it.
 * Returns true if the file was created or updated.
 */
export const ensureCursorRule = (enabled: boolean): boolean => {
  try {
    if (!fs.existsSync(CURSOR_RULE_DIR)) {
      fs.mkdirSync(CURSOR_RULE_DIR, { recursive: true });
      console.log('[Autopilot] Created ~/.cursor/rules/ directory');
    }

    const content = buildCursorRuleContent(enabled);
    let needsUpdate = false;

    if (!fs.existsSync(CURSOR_RULE_PATH)) {
      console.log('[Autopilot] Creating ~/.cursor/rules/after_each_chat.mdc...');
      needsUpdate = true;
    } else {
      const existingContent = fs.readFileSync(CURSOR_RULE_PATH, 'utf8');
      if (existingContent.trim() !== content.trim()) {
        console.log('[Autopilot] Updating ~/.cursor/rules/after_each_chat.mdc...');
        needsUpdate = true;
      }
    }

    if (needsUpdate) {
      fs.writeFileSync(CURSOR_RULE_PATH, content, { mode: 0o644 });
      console.log('[Autopilot] Cursor rule written (alwaysApply=%s):', enabled, CURSOR_RULE_PATH);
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
 *
 * When `enabled` is false the cursor rule is written with
 * `alwaysApply: false` and env vars / send script are still
 * provisioned so the user can toggle on without a restart.
 */
export const load = (
  envCollection: vscode.EnvironmentVariableCollection,
): AutopilotConfig => {
  console.log('[Autopilot] Loading configuration from VS Code settings...');

  const config = vscode.workspace.getConfiguration('autopilot');
  const enabled = config.get<boolean>('enabled') ?? false;

  ensureCursorRule(enabled);
  ensureSendScript();
  syncEnvVars(envCollection);

  const result: AutopilotConfig = {
    enabled,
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

  console.log('[Autopilot] Configuration loaded (enabled=%s)', enabled);
  return result;
};
