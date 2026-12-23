import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDoomBot, resolveConfig } from '../dist/index.js';

describe('gemini provider & stream error surfacing', () => {
  it('defaults google provider to gemini-3.5-flash-lite instead of deprecated 2.5 flash', () => {
    const cfg = resolveConfig({ model: { provider: 'google', model: undefined as any } }, {});
    assert.equal(cfg.model.model, 'gemini-3.5-flash-lite');
  });

  it('surfaces real HTTP error details from streamText instead of generic empty-stream error', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-gem-err-'));
    const bot = createDoomBot({
      workspaceDir: dir,
      model: { provider: 'google', model: 'gemini-3.5-flash-lite', apiKey: 'AIza-invalid' },
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    try {
      await assert.rejects(
        () => bot.run({ prompt: 'hello gemini' }),
        /\[HTTP 400\].*API key not valid/,
      );
    } finally {
      globalThis.fetch = origFetch;
      await bot.close();
    }
  });

  it('supports /api/keys/models, /api/keys/test, and stateless X-Doom-Key-Envelope across cold instances', async () => {
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-instA-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-instB-'));
    process.env.DOOM_ENCRYPTION_KEY = 'shared-vercel-master-key-for-test';

    const botA = createDoomBot({ workspaceDir: dirA, gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' } });
    const botB = createDoomBot({ workspaceDir: dirB, gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' } });
    const gwA = await botA.startGateway();
    const gwB = await botB.startGateway();

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(gwA.url) || url.startsWith(gwB.url)) {
        return origFetch(input, init);
      }
      if (url.includes('/v1beta/models?')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      // 1. Live model catalog listing filters to generateContent models
      const modelsRes = await fetch(`${gwA.url}/api/keys/models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', apiKey: 'AIza-live-test' }),
      }).then((r) => r.json() as Promise<any>);
      assert.deepEqual(modelsRes.models, ['gemini-3.5-flash-lite', 'gemini-4-neon']);

      // 2. Save key on Instance A -> returns encrypted envelope (no plaintext)
      const saved = await fetch(`${gwA.url}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          apiKey: 'AIza-secret-gemini-1234',
        }),
      }).then((r) => r.json() as Promise<any>);
      assert.ok(saved.envelope);
      assert.ok(!saved.envelope.includes('AIza-secret-gemini-1234'));

      // 3. Cold Instance B has zero keys, yet /api/keys/test succeeds via X-Doom-Key-Envelope!
      assert.equal(botB.db.listApiKeys().length, 0);
      const testRes = await fetch(`${gwB.url}/api/keys/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Doom-Key-Envelope': saved.envelope,
        },
        body: JSON.stringify({}),
      }).then((r) => r.json() as Promise<any>);
      assert.equal(testRes.ok, true);
      assert.equal(testRes.provider, 'google');
      assert.equal(testRes.reply, 'OK');
      assert.equal(botB.db.listApiKeys().length, 1);
    } finally {
      globalThis.fetch = origFetch;
      delete process.env.DOOM_ENCRYPTION_KEY;
      await botA.close();
      await botB.close();
    }
  });
});
