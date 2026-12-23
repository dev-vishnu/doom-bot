import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeHmacSignature,
  createDiscordChannelPlugin,
  createDoomBot,
  createSlackChannelPlugin,
  createTelegramChannelPlugin,
  createWebhookChannelPlugin,
  HookRegistry,
} from '../dist/index.js';

describe('sdk/HookRegistry', () => {
  it('rewrites prompts, blocks disallowed turns/tools, and runs afterTurn hooks', async () => {
    const hooks = new HookRegistry();
    const afterLog: string[] = [];

    hooks.onBeforeTurn((ctx) => {
      if (ctx.prompt.includes('forbidden')) return { block: true, reason: 'Policy block' };
      return { prompt: ctx.prompt.replace('secret-123', '[REDACTED]') };
    });
    hooks.onAfterTurn((ctx) => {
      afterLog.push(ctx.text);
    });
    hooks.onBeforeToolCall((ctx) => {
      if (ctx.tool === 'drop_db') return { block: true, reason: 'Destructive call blocked' };
    });

    const rewritten = await hooks.runBeforeTurn({ sessionId: 's1', prompt: 'key is secret-123', source: 'cli' });
    assert.equal(rewritten.prompt, 'key is [REDACTED]');
    assert.equal(rewritten.blocked, undefined);

    const blocked = await hooks.runBeforeTurn({ sessionId: 's1', prompt: 'forbidden action', source: 'cli' });
    assert.equal(blocked.blocked, 'Policy block');

    const toolBlock = await hooks.runBeforeToolCall({ sessionId: 's1', tool: 'drop_db', input: {} });
    assert.equal(toolBlock.blocked, 'Destructive call blocked');

    await hooks.runAfterTurn({ sessionId: 's1', text: 'ok', steps: 1, durationMs: 5 });
    assert.deepEqual(afterLog, ['ok']);
  });
});

describe('plugins/channels', () => {
  it('handles HMAC-signed webhooks, Slack challenge, Discord, and Telegram adapters', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-ch-'));
    const bot = createDoomBot({
      workspaceDir: dir,
      gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' },
    });

    const outboundCalls: Array<{ url: string; body: string }> = [];
    const origFetch = globalThis.fetch;

    await bot.use(createWebhookChannelPlugin({ signingSecret: 'whsec_test' }));
    await bot.use(createSlackChannelPlugin({ botToken: 'xoxb-test' }));
    await bot.use(createDiscordChannelPlugin({ botToken: 'disc-test' }));
    await bot.use(createTelegramChannelPlugin({ botToken: 'tg-test' }));

    const gw = await bot.startGateway();

    // Stub only external provider API hosts; pass localhost through to our real Gateway.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(gw.url)) {
        return origFetch(input, init);
      }
      outboundCalls.push({ url, body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    try {
      // 1. Webhook rejects bad signature
      const badHook = await fetch(`${gw.url}/channels/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Doom-Signature': 'sha256=bad' },
        body: JSON.stringify({ text: 'hello webhook' }),
      });
      assert.equal(badHook.status, 401);

      // 2. Webhook accepts valid HMAC signature
      const bodyStr = JSON.stringify({ text: 'hello webhook', sessionId: 'w1' });
      const goodHook = await fetch(`${gw.url}/channels/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Doom-Signature': computeHmacSignature(bodyStr, 'whsec_test'),
        },
        body: bodyStr,
      }).then((r) => r.json() as Promise<any>);
      assert.match(goodHook.text, /hello webhook/);

      // 3. Slack url_verification challenge
      const challenge = await fetch(`${gw.url}/channels/slack/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'url_verification', challenge: 'abc-123' }),
      }).then((r) => r.json() as Promise<any>);
      assert.equal(challenge.challenge, 'abc-123');

      // 4. Slack, Discord, Telegram outbound reply dispatch
      await fetch(`${gw.url}/channels/slack/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: { type: 'message', channel: 'C1', user: 'U1', text: 'hi slack' } }),
      });
      await fetch(`${gw.url}/channels/discord`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel_id: 'D1', content: 'hi discord', author: { id: 'A1' } }),
      });
      await fetch(`${gw.url}/channels/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { chat: { id: 999 }, from: { id: 1 }, text: 'hi telegram' } }),
      });

      assert.equal(outboundCalls.length, 3);
      assert.match(outboundCalls[0]!.url, /slack\.com/);
      assert.match(outboundCalls[1]!.url, /discord\.com/);
      assert.match(outboundCalls[2]!.url, /api\.telegram\.org/);
    } finally {
      globalThis.fetch = origFetch;
      await bot.close();
    }
  });
});
