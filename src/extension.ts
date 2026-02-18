import * as vscode from 'vscode';
import { exec } from 'child_process';
import { load, syncEnvVars, ensureCursorRule } from './core/store';
import { adapterMap } from './adapters';
import type { Adapter } from './adapters';

const OPEN_COMMANDS   = ['composer.startComposerPrompt'];
const FOCUS_COMMANDS  = ['aichat.newfollowupaction'];
const SUBMIT_COMMANDS = ['composer.submitComposerPrompt','aichat.submitFollowupAction','composer.sendPrompt','cursor.chat.send'];
const SEND_KEYBIND    = 'cursor.sendKeyBinding';

export function activate(ctx: vscode.ExtensionContext) {
  console.log('[Autopilot] Extension activation started');

  try {
    // ── Commands ──────────────────────────────────────────────────

    const cursorInjectDisposable = vscode.commands.registerCommand('cursorInject.send', async (text?: string) => {
      console.log('[cursorInject] Command executed with text:', text);

      if (text == null || text.trim() === '') {
        text = await vscode.window.showInputBox({
          prompt: 'Enter text to inject into Cursor Chat',
          placeHolder: 'Type your message here...'
        });
      }

      if (text == null || text.trim() === '') {
        console.log('[cursorInject] No text provided, cancelling...');
        return;
      }

      await injectTextToChat(text);
    });
    ctx.subscriptions.push(cursorInjectDisposable);
    console.log('[Autopilot] cursorInject.send command registered');

    const testDisposable = vscode.commands.registerCommand('autopilot.test', async () => {
      const testMessage = `Test message from Autopilot ${new Date().toLocaleTimeString()}`;
      vscode.window.showInformationMessage(`Testing injection: ${testMessage}`);
      await injectTextToChat(testMessage);
    });
    ctx.subscriptions.push(testDisposable);
    console.log('[Autopilot] autopilot.test command registered');

    // ── Load config & initialize adapters ─────────────────────────

    const envCollection = ctx.environmentVariableCollection;
    envCollection.description = new vscode.MarkdownString(
      'Autopilot Telegram credentials for outbound messages',
    );
    const store = load(envCollection);
    console.log('[Autopilot] Configuration loaded, enabled:', store.enabled);

    const actives: Adapter[] = [];

    if (store.enabled) {
      const needsConfiguration = store.adapters.some((name: string) => {
        if (name === 'telegram') {
          return store.telegram.token === '' || store.telegram.chatId === '';
        }
        if (name === 'email') {
          return store.email.user === '';
        }
        if (name === 'feishu') {
          return store.feishu.appId === '';
        }
        return false;
      });

      if (needsConfiguration) {
        vscode.window.showWarningMessage(
          'Cursor Autopilot: Please configure your adapters in Settings (search "autopilot").',
          'Open Settings'
        ).then((selection) => {
          if (selection === 'Open Settings') {
            vscode.commands.executeCommand(
              'workbench.action.openSettings',
              'autopilot'
            );
          }
        });
      }

      // Initialize adapters for inbound message handling.
      // Outbound is handled directly by the agent piping to telegram-send.py.
      store.adapters.forEach((name: string) => {
        const factory = adapterMap[name];
        if (factory == null) {
          vscode.window.showWarningMessage(`Unknown adapter: ${name}`);
          return;
        }
        try {
          const adapterConfig = (store[name] ?? {}) as Record<string, unknown>;
          const adapter = factory(adapterConfig);
          actives.push(adapter);
          console.log(`[Autopilot] Adapter ${name} initialized (inbound polling)`);
        } catch (err: unknown) {
          console.error(`[Autopilot] Adapter ${name} init failed:`, err);
          vscode.window.showErrorMessage(`Adapter ${name} init failed: ${err}`);
        }
      });

      // Wire inbound replies to Cursor chat injection
      actives.forEach(a => a.onReply(r => {
        const resp = r.trim() === '1' ? 'Continue' : r.trim() === '2' ? 'Stop' : r;
        injectWithFocus(resp).catch((err: unknown) => {
          console.error('[Autopilot] Injection failed:', err);
        });
      }));
    } else {
      console.log('[Autopilot] Disabled — skipping adapter initialization');
    }

    // ── React to settings changes ─────────────────────────────────

    const configListener = vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('autopilot')) {
        console.log('[Autopilot] Settings changed, re-syncing...');
        const cfg = vscode.workspace.getConfiguration('autopilot');
        const enabled = cfg.get<boolean>('enabled') ?? false;
        ensureCursorRule(enabled);
        syncEnvVars(envCollection);
      }
    });
    ctx.subscriptions.push(configListener);

    // ── Dispose adapters on deactivation ──────────────────────────

    ctx.subscriptions.push({
      dispose: () => {
        actives.forEach(a => {
          if (a.dispose != null) {
            a.dispose();
          }
        });
        // Disable the cursor rule so it won't fire without the extension
        ensureCursorRule(false);
        console.log('[Autopilot] Deactivated — cursor rule set to alwaysApply: false');
      }
    });

    // ── Status ────────────────────────────────────────────────────

    const status = store.enabled ? 'ON' : 'OFF';
    vscode.window.showInformationMessage(
      `Autopilot ${status} | adapters: ${store.adapters.join(',')}`,
    );
    console.log('[Autopilot] Extension activation completed');

  } catch (error: unknown) {
    console.error('[Autopilot] Extension activation failed:', error);
    vscode.window.showErrorMessage(`Cursor Autopilot activation failed: ${error}`);
  }
}

// ── Chat injection ─────────────────────────────────────────────────

async function injectTextToChat(text: string) {
  console.log('[cursorInject] Injecting text:', text);

  const cmds = await vscode.commands.getCommands(true);

  // Open composer
  for (const id of OPEN_COMMANDS) {
    if (cmds.includes(id)) {
      await vscode.commands.executeCommand(id);
      console.log(`[cursorInject] Executed: ${id}`);
      break;
    }
  }
  await delay(300);

  // Focus composer
  for (const id of FOCUS_COMMANDS) {
    if (cmds.includes(id)) {
      await vscode.commands.executeCommand(id);
      console.log(`[cursorInject] Executed: ${id}`);
      break;
    }
  }
  await delay(200);

  // Paste text via clipboard
  await vscode.env.clipboard.writeText(text);
  if (cmds.includes(SEND_KEYBIND)) {
    await vscode.commands.executeCommand(SEND_KEYBIND, {
      text: process.platform === 'darwin' ? 'cmd+v' : 'ctrl+v'
    });
  } else {
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
  }
  await delay(100);

  // Submit prompt
  let submitted = false;
  for (const id of SUBMIT_COMMANDS) {
    if (cmds.includes(id)) {
      await vscode.commands.executeCommand(id);
      console.log(`[cursorInject] Submitted via: ${id}`);
      submitted = true;
      break;
    }
  }

  if (!submitted && cmds.includes(SEND_KEYBIND)) {
    await vscode.commands.executeCommand(SEND_KEYBIND, {
      text: process.platform === 'darwin' ? 'cmd+enter' : 'ctrl+enter'
    });
    console.log('[cursorInject] Submitted via keybind');
    submitted = true;
  }

  if (!submitted) {
    console.log('[cursorInject] Fallback: OS-level Cmd/Ctrl+Enter');
    await osLevelSend();
  }
}

function delay(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

async function focusThisWindow(): Promise<boolean> {
  const workspaceName = vscode.workspace.name ?? '';

  if (process.platform === 'darwin' && workspaceName !== '') {
    const script = `
      tell application "System Events"
        tell process "Cursor"
          set frontmost to true
          repeat with w in windows
            if name of w contains "${workspaceName}" then
              perform action "AXRaise" of w
              return "ok"
            end if
          end repeat
        end tell
      end tell
      return "not_found"
    `;
    try {
      const result = await execPromiseOutput(`osascript -e '${script}'`);
      console.log('[Autopilot] focusThisWindow result:', result.trim());
      return result.trim() === 'ok';
    } catch (err: unknown) {
      console.error('[Autopilot] focusThisWindow failed:', err);
      return false;
    }
  } else if (process.platform === 'linux' && workspaceName !== '') {
    try {
      await execPromise(`wmctrl -a "${workspaceName}"`);
      return true;
    } catch (err: unknown) {
      console.error('[Autopilot] focusThisWindow failed:', err);
      return false;
    }
  }
  return false;
}

async function injectWithFocus(text: string) {
  if (!vscode.window.state.focused) {
    console.log('[Autopilot] Window unfocused, focusing before injection...');
    await focusThisWindow();
    await delay(500);
  }
  await injectTextToChat(text);
}

async function osLevelSend() {
  console.log('[cursorInject] Using OS-level fallback...');

  if (process.platform === 'darwin') {
    await focusThisWindow();
    await delay(200);
    await execPromise(`osascript -e 'tell application "System Events" to keystroke return using {command down}'`);
    console.log('[cursorInject] Sent Cmd+Enter via AppleScript');
  } else if (process.platform === 'linux') {
    await execPromise(`wmctrl -a "Cursor"`);
    await delay(200);
    await execPromise(`xdotool key ctrl+Return`);
    console.log('[cursorInject] Sent Ctrl+Enter via xdotool');
  } else {
    vscode.window.showWarningMessage('OS-level fallback not implemented for this platform. Please press Enter manually.');
  }
}

function execPromise(cmd: string) {
  return new Promise<void>((resolve, reject) => {
    exec(cmd, (err) => (err != null ? reject(err) : resolve()));
  });
}

function execPromiseOutput(cmd: string) {
  return new Promise<string>((resolve, reject) => {
    exec(cmd, (err, stdout) => (err != null ? reject(err) : resolve(stdout)));
  });
}

export function deactivate() {}
