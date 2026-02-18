import TelegramBot from 'node-telegram-bot-api';
import type { Adapter } from '.';

interface TelegramConfig {
  token: string;
  chatId: string;
  proxy?: string;
}

/**
 * Telegram adapter — inbound only.
 * Outbound summaries are sent by the AI agent directly via curl
 * (see cursor rule at ~/.cursor/rules/after_each_chat.mdc).
 */
export default function Telegram(cfg: Record<string, unknown>): Adapter {
  const config = cfg as unknown as TelegramConfig;

  console.log('[Telegram] Initializing adapter (inbound polling):', {
    hasToken: config.token !== '',
    chatId: config.chatId,
  });

  if (config.token === '' || config.chatId === '') {
    console.error('[Telegram] Missing token or chatId, adapter disabled');
    return {
      onReply: () => {},
      dispose: () => {},
    };
  }

  const botOptions: TelegramBot.ConstructorOptions = {
    polling: {
      interval: 1000,
      autoStart: true,
      params: {
        timeout: 10,
      },
    },
  };

  let bot: TelegramBot;
  let replyHandler: (r: string) => void = () => {};
  let isDisposed = false;

  try {
    bot = new TelegramBot(config.token, botOptions);
    console.log('[Telegram] Bot created, polling for inbound messages');
  } catch (err: unknown) {
    console.error('[Telegram] Failed to create bot:', err);
    return {
      onReply: () => {},
      dispose: () => {},
    };
  }

  bot.on('error', (error: Error) => {
    console.error('[Telegram] Bot error:', error.message);
    if (
      error.message.includes('ETIMEOUT') ||
      error.message.includes('ECONNRESET') ||
      error.message.includes('socket disconnected')
    ) {
      console.log('[Telegram] Network error, will retry automatically');
    }
  });

  bot.on('polling_error', (error: Error) => {
    if (error.message.includes('ETIMEOUT')) {
      console.log('[Telegram] Polling timeout, will retry');
    } else if (error.message.includes('Unauthorized')) {
      console.error('[Telegram] Bot token is invalid or expired');
    } else {
      console.error('[Telegram] Polling error:', error.message);
    }
  });

  bot.on('message', (m: TelegramBot.Message) => {
    if (isDisposed) {
      return;
    }

    console.log('[Telegram] Received message from chat:', m.chat.id);

    if (m.chat.id.toString() === config.chatId) {
      replyHandler(m.text ?? '');
    }
  });

  return {
    onReply: (h) => {
      replyHandler = h;
    },

    dispose: () => {
      isDisposed = true;
      try {
        bot.stopPolling();
        console.log('[Telegram] Polling stopped');
      } catch (err: unknown) {
        console.error('[Telegram] Error stopping polling:', err);
      }
    },
  };
}
