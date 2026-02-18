export interface Adapter {
  /** Inbound: register a handler for messages received from the adapter */
  onReply(h: (r: string) => void): void;
  /** Cleanup polling/connections */
  dispose?(): void;
}

type AdapterFactory = (cfg: Record<string, unknown>) => Adapter;

import Email from './email';
import Telegram from './telegram';
import Feishu from './feishu';

export const adapterMap: Record<string, AdapterFactory> = {
  email: Email,
  telegram: Telegram,
  feishu: Feishu,
};