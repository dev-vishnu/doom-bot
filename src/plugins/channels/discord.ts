import type { ChannelMessageHandler, DoomPlugin } from '../../core/types.js';
import { definePlugin } from '../../sdk/plugin.js';

export interface DiscordChannelOptions {
  botToken: string;
  path?: string;
}

/**
 * Discord message relay channel adapter using Discord REST API v10.
 */
export function createDiscordChannelPlugin(options: DiscordChannelOptions): DoomPlugin {
  const routePath = options.path ?? '/channels/discord';
  let dispatch: ChannelMessageHandler | null = null;

  return definePlugin({
    name: 'channel:discord',
    version: '1.0.0',
    description: 'Discord REST v10 channel adapter',
    channels: [
      {
        name: 'discord',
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
          const payload = (body ?? {}) as {
            channel_id?: string;
            content?: string;
            author?: { id?: string; bot?: boolean };
          };

          if (payload.author?.bot || !payload.channel_id || !payload.content || !dispatch) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ignored: true }));
            return;
          }

          const reply = await dispatch({
            channel: 'discord',
            sessionId: payload.channel_id,
            senderId: payload.author?.id,
            text: payload.content,
          });

          await fetch(`https://discord.com/api/v10/channels/${payload.channel_id}/messages`, {
            method: 'POST',
            headers: {
              Authorization: `Bot ${options.botToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ content: reply.text.slice(0, 2000) }),
          });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, text: reply.text }));
        },
      },
    ],
  });
}
