import crypto from 'node:crypto';
import type { ChannelMessageHandler, DoomPlugin } from '../../core/types.js';
import { definePlugin } from '../../sdk/plugin.js';

export interface WebhookChannelOptions {
  /** HTTP route mounted on the Gateway (default: `/channels/webhook`). */
  path?: string;
  /** Optional HMAC-SHA256 signing secret verified via `X-Doom-Signature`. */
  signingSecret?: string;
  /** Optional callback URL to POST agent replies asynchronously. */
  callbackUrl?: string;
}

export function computeHmacSignature(payload: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`;
}

export function verifyHmacSignature(payload: string, secret: string, signatureHeader?: string): boolean {
  if (!signatureHeader) return false;
  const expected = computeHmacSignature(payload, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Universal signed webhook channel adapter.
 * Plug ANY external app or workflow automation into Doom Bot over HTTP.
 */
export function createWebhookChannelPlugin(options: WebhookChannelOptions = {}): DoomPlugin {
  const routePath = options.path ?? '/channels/webhook';
  let dispatch: ChannelMessageHandler | null = null;

  return definePlugin({
    name: 'channel:webhook',
    version: '1.0.0',
    description: `Signed HTTP webhook channel mounted at ${routePath}`,
    channels: [
      {
        name: 'webhook',
        description: 'Universal HMAC-signed HTTP webhook adapter',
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
        handler: async (req, res, { body }) => {
          const rawBody = JSON.stringify(body ?? {});
          if (options.signingSecret) {
            const sig = req.headers['x-doom-signature'];
            const sigStr = Array.isArray(sig) ? sig[0] : sig;
            if (!verifyHmacSignature(rawBody, options.signingSecret, sigStr)) {
              res.writeHead(401, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Invalid HMAC signature' }));
              return;
            }
          }

          const payload = (body ?? {}) as { text?: string; sessionId?: string; senderId?: string };
          if (!payload.text || !dispatch) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing text or channel not started' }));
            return;
          }

          const reply = await dispatch({
            channel: 'webhook',
            sessionId: payload.sessionId ?? 'default',
            senderId: payload.senderId,
            text: payload.text,
          });

          if (options.callbackUrl) {
            await fetch(options.callbackUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(reply),
            }).catch(() => undefined);
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
        },
      },
    ],
  });
}
