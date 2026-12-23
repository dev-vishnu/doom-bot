import type { ChannelMessageHandler, DoomPlugin } from '../../core/types.js';
import { definePlugin } from '../../sdk/plugin.js';

export interface SlackChannelOptions {
  botToken: string;
  path?: string;
}

/**
 * Slack Events API channel adapter.
 * Handles `url_verification` challenges and replies via `chat.postMessage`.
 */
export function createSlackChannelPlugin(options: SlackChannelOptions): DoomPlugin {
  const routePath = options.path ?? '/channels/slack/events';
  let dispatch: ChannelMessageHandler | null = null;

  return definePlugin({
    name: 'channel:slack',
    version: '1.0.0',
    description: 'Slack Events API + chat.postMessage channel adapter',
    channels: [
      {
        name: 'slack',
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
            type?: string;
            challenge?: string;
            event?: { type?: string; text?: string; channel?: string; user?: string; bot_id?: string };
          };

          if (payload.type === 'url_verification' && payload.challenge) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ challenge: payload.challenge }));
            return;
          }

          const ev = payload.event;
          if (!ev || ev.bot_id || !ev.text || !ev.channel || !dispatch) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, ignored: true }));
            return;
          }

          const reply = await dispatch({
            channel: 'slack',
            sessionId: ev.channel,
            senderId: ev.user,
            text: ev.text,
          });

          await fetch('https://slack.com/api/chat.postMessage', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${options.botToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ channel: ev.channel, text: reply.text }),
          });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, text: reply.text }));
        },
      },
    ],
  });
}
