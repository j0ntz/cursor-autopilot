import fs from 'fs';
import os from 'os';
import path from 'path';
import * as vscode from 'vscode';

// ── Types ──────────────────────────────────────────────────────────

interface TelegramRoutingEntry {
  token: string;
  chatId: string;
}

interface RoutingEntry {
  telegram?: TelegramRoutingEntry;
}

interface RoutingMap {
  [folderName: string]: RoutingEntry;
}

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
const ROUTING_PATH = path.join(AUTOPILOT_DIR, 'routing.json');
const CURSOR_RULE_DIR = path.join(os.homedir(), '.cursor', 'rules');
const CURSOR_RULE_PATH = path.join(CURSOR_RULE_DIR, 'after_each_chat.mdc');

// ── Cursor rule content ────────────────────────────────────────────
// The agent reads routing.json and curls the Telegram API directly.
// No intermediate files, no watcher, no dispatcher.

const cursorRuleContent = `---
description: Send chat summary to Telegram at end of each turn
alwaysApply: true
---

# Chat-End Summary via Telegram

At the **end of every chat turn**, do the following without exception:

1. **Read** the routing config:
   \`\`\`bash
   cat ~/.cursor-autopilot/routing.json
   \`\`\`

2. **Look up** the entry matching your workspace root folder name (the base name of your current project directory).

3. **Compose** your summary with two fields:
   - \`summary\`: one-paragraph recap of *this* chat turn (decisions, blockers, next steps).
   - \`current_status\`: a brief snapshot of overall project progress.

4. **Send** to Telegram using the \`telegram.token\` and \`telegram.chatId\` from the routing entry:
   \`\`\`bash
   curl -s -X POST "https://api.telegram.org/bot<TOKEN>/sendMessage" \\
     -H "Content-Type: application/json" \\
     -d '{"chat_id":"<CHAT_ID>","text":"<MESSAGE>","parse_mode":"Markdown"}'
   \`\`\`
   Replace \`<TOKEN>\` and \`<CHAT_ID>\` with values from the routing entry. Format \`<MESSAGE>\` as:
   \`\`\`
   📝 *Summary*
   <your summary>

   ➡️ *Current Status*
   <your current_status>

   Reply 1=continue or type any instruction to continue building
   \`\`\`
   Properly escape any JSON special characters (quotes, newlines) in the message body.

5. **Silence** — do **not** ask for confirmation or print extra explanation beyond running the commands.
`;

// ── Routing file management ────────────────────────────────────────

const readRoutingMap = (): RoutingMap => {
  try {
    if (fs.existsSync(ROUTING_PATH)) {
      const raw = fs.readFileSync(ROUTING_PATH, 'utf8');
      return JSON.parse(raw) as RoutingMap;
    }
  } catch (err: unknown) {
    console.error('[Autopilot] Error reading routing.json:', err);
  }
  return {};
};

const writeRoutingMap = (map: RoutingMap): void => {
  try {
    if (!fs.existsSync(AUTOPILOT_DIR)) {
      fs.mkdirSync(AUTOPILOT_DIR, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(ROUTING_PATH, JSON.stringify(map, null, 2), { mode: 0o600 });
    console.log('[Autopilot] Routing map updated at:', ROUTING_PATH);
  } catch (err: unknown) {
    console.error('[Autopilot] Error writing routing.json:', err);
  }
};

/**
 * Reads adapter credentials from VS Code settings for each workspace folder
 * and writes them to ~/.cursor-autopilot/routing.json keyed by folder name.
 */
export const ensureRoutingEntry = (): void => {
  const folders = vscode.workspace.workspaceFolders;
  if (folders == null) {
    return;
  }

  const map = readRoutingMap();
  let changed = false;

  for (const folder of folders) {
    const config = vscode.workspace.getConfiguration('autopilot', folder.uri);
    const token = config.get<string>('telegram.token') ?? '';
    const chatId = config.get<string>('telegram.chatId') ?? '';

    const entry: RoutingEntry = {};
    if (token !== '' && chatId !== '') {
      entry.telegram = { token, chatId };
    }

    const existing = map[folder.name];
    if (JSON.stringify(existing) !== JSON.stringify(entry)) {
      map[folder.name] = entry;
      changed = true;
    }
  }

  if (changed) {
    writeRoutingMap(map);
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
 * Loads configuration from VS Code settings, ensures routing.json and cursor
 * rule are up to date, and returns a config object compatible with the
 * adapter factory pattern.
 */
export const load = (): AutopilotConfig => {
  console.log('[Autopilot] Loading configuration from VS Code settings...');

  ensureCursorRule();
  ensureRoutingEntry();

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
