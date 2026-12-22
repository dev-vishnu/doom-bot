import type { ChannelMessageHandler, DoomPlugin } from '../../core/types.js';
import { definePlugin } from '../../sdk/plugin.js';

export interface TelegramChannelOptions {
  botToken: string;
  path?: string;
}

/**
 * Telegram Bot API webhook channel adapter.
 */
export function createTelegramChannelPlugin(options: TelegramChannelOptions): DoomPlugin {
  const routePath = options.path ?? '/channels/telegram';
  let dispatch: ChannelMessageHandler | null = null;

  return definePlugin({
    name: 'channel:telegram',
    version: '1.0.0',
    description: 'Telegram Bot API webhook adapter',
    channels: [
      {
        name: 'telegram',
        start: (onMessage) => {
          dispatch = onMessage;
        },
        stop: () => {
          dispatch = null;
        },
      },
    ],
    routes: [
      {
        method: 'POST',
        path: routePath,
        handler: async (_req, res, { body }) => {
          const update = (body ?? {}) as {
            message?: { chat?: { id?: number | string }; from?: { id?: number | string }; text?: string };
          };
          const msg = update.message;
          if (!msg?.chat?.id || !msg.text || !dispatch) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ignored: true }));
            return;
          }

          const reply = await dispatch({
            channel: 'telegram',
            sessionId: String(msg.chat.id),
            senderId: msg.from?.id ? String(msg.from.id) : undefined,
            text: msg.text,
          });

          await fetch(`https://api.telegram.org/bot${options.botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: msg.chat.id, text: reply.text }),
          });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, text: reply.text }));
        },
      },
    ],
  });
}
