import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createDoomBot,
  createSessionToken,
  decryptSecret,
  deriveUserVaultKey,
  encryptSecret,
  renderControlUi,
  resolveVaultKey,
  SESSION_COOKIE_NAME,
  startGatewayServer,
  verifySessionToken,
  type SessionUser,
} from '../dist/index.js';

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doom-auth-test-'));
}

describe('Session tokens & per-user key derivation', () => {
  it('roundtrips valid signed session token and rejects tampered/expired tokens', () => {
    const secret = Buffer.alloc(32, 7);
    const user: SessionUser = {
      id: 'google:12345',
      email: 'alice@example.com',
      name: 'Alice Example',
      picture: 'https://example.com/alice.png',
    };

    const token = createSessionToken(user, secret, 3600);
    const verified = verifySessionToken(token, secret);
    assert.deepEqual(verified, user);

    // Tampered signature rejected
    const [payload, sig] = token.split('.');
    assert.equal(verifySessionToken(`${payload}.${sig?.slice(0, -2)}xx`, secret), null);

    // Wrong secret rejected
    assert.equal(verifySessionToken(token, Buffer.alloc(32, 9)), null);

    // Expired token rejected
    const expired = createSessionToken(user, secret, -10);
    assert.equal(verifySessionToken(expired, secret), null);
  });

  it('isolates AES-256-GCM ciphertexts cryptographically per user', () => {
    const master = Buffer.alloc(32, 42);
    const keyA = deriveUserVaultKey(master, 'google:user-a');
    const keyB = deriveUserVaultKey(master, 'google:user-b');
    assert.notDeepEqual(keyA, keyB);

    const enc = encryptSecret('AIzaSyUserASecret12345', keyA);
    assert.equal(decryptSecret(enc, keyA), 'AIzaSyUserASecret12345');
    assert.throws(() => decryptSecret(enc, keyB));
  });
});

describe('Multi-user isolation, Google OAuth, and PWA routes', () => {
  it('isolates keys, envelopes, memories, persona docs, and sessions per user', async () => {
    const ws = tmpWorkspace();
    const bot = await createDoomBot({ workspaceDir: ws, gateway: { port: 0 } });
    const gw = await startGatewayServer(bot, { renderControlUi: () => renderControlUi('Doom Bot') });
    const master = resolveVaultKey(ws);

    const userA: SessionUser = { id: 'google:alice', email: 'alice@example.com', name: 'Alice' };
    const userB: SessionUser = { id: 'google:bob', email: 'bob@example.com', name: 'Bob' };
    const cookieA = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken(userA, master))}`;
    const cookieB = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken(userB, master))}`;

    try {
      // Save different keys for Alice and Bob
      const saveA = await fetch(`${gw.url}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          label: 'Alice Key',
          apiKey: 'AIzaSyAliceKey9999',
        }),
      }).then((r) => r.json()) as { key: { id: string; keyHint: string }; envelope: string };

      const saveB = await fetch(`${gw.url}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieB },
        body: JSON.stringify({
          provider: 'openai',
          model: 'gpt-4.1-mini',
          label: 'Bob Key',
          apiKey: 'sk-bob-secret-8888',
        }),
      }).then((r) => r.json()) as { key: { id: string; keyHint: string }; envelope: string };

      assert.ok(saveA.envelope);
      assert.ok(saveB.envelope);

      // Listing keys is strictly scoped
      const keysA = await fetch(`${gw.url}/api/keys`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { keys: Array<{ id: string; label: string }> };
      const keysB = await fetch(`${gw.url}/api/keys`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { keys: Array<{ id: string; label: string }> };
      assert.deepEqual(keysA.keys.map((k) => k.label), ['Alice Key']);
      assert.deepEqual(keysB.keys.map((k) => k.label), ['Bob Key']);

      // Alice cannot activate or delete Bob's key
      const crossAct = await fetch(`${gw.url}/api/keys/${saveB.key.id}/activate`, {
        method: 'POST',
        headers: { Cookie: cookieA },
      });
      assert.equal(crossAct.status, 404);
      const crossDel = await fetch(`${gw.url}/api/keys/${saveB.key.id}`, {
        method: 'DELETE',
        headers: { Cookie: cookieA },
      });
      assert.equal(crossDel.status, 404);

      // Cross-user encrypted envelope replay fails for a brand-new user C with no stored keys
      const userC: SessionUser = { id: 'google:charlie', email: 'charlie@example.com', name: 'Charlie' };
      const cookieC = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken(userC, master))}`;
      const keysC = await fetch(`${gw.url}/api/keys`, {
        headers: { Cookie: cookieC, 'X-Doom-Key-Envelope': saveA.envelope },
      }).then((r) => r.json()) as { keys: unknown[] };
      assert.equal(keysC.keys.length, 0);

      // Remove keys so chat falls back to mock provider cleanly for session/memory isolation test
      await fetch(`${gw.url}/api/keys/${saveA.key.id}`, { method: 'DELETE', headers: { Cookie: cookieA } });
      await fetch(`${gw.url}/api/keys/${saveB.key.id}`, { method: 'DELETE', headers: { Cookie: cookieB } });

      // Per-user memories
      await fetch(`${gw.url}/api/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: 'Alice prefers dark roast espresso', tier: 'long-term' }),
      });
      await fetch(`${gw.url}/api/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieB },
        body: JSON.stringify({ content: 'Bob prefers jasmine green tea', tier: 'long-term' }),
      });

      const memSearchA = await fetch(`${gw.url}/api/memory?q=espresso`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { results: Array<{ entry: { content: string } }> };
      const memSearchB = await fetch(`${gw.url}/api/memory?q=espresso`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { results: Array<{ entry: { content: string } }> };
      assert.equal(memSearchA.results.length, 1);
      assert.equal(memSearchB.results.length, 0);

      // Per-user persona doc (SOUL.md)
      await fetch(`${gw.url}/api/workspace/SOUL.md`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ content: '# Alice Soul\nSpeak like a pirate.' }),
      });
      const soulA = await fetch(`${gw.url}/api/workspace/SOUL.md`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { content: string };
      const soulB = await fetch(`${gw.url}/api/workspace/SOUL.md`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { content: string };
      assert.match(soulA.content, /pirate/);
      assert.doesNotMatch(soulB.content, /pirate/);

      // Per-user multi-session persistence
      await fetch(`${gw.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieA },
        body: JSON.stringify({ sessionId: 'project-x', prompt: 'Hello from Alice session' }),
      });
      const sessionsA = await fetch(`${gw.url}/api/sessions`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { sessions: Array<{ sessionId: string }> };
      const sessionsB = await fetch(`${gw.url}/api/sessions`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { sessions: Array<{ sessionId: string }> };
      assert.ok(sessionsA.sessions.some((s) => s.sessionId === 'project-x'));
      assert.equal(sessionsB.sessions.some((s) => s.sessionId === 'project-x'), false);

      const msgsA = await fetch(`${gw.url}/api/sessions/project-x`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { messages: Array<{ role: string }> };
      const msgsB = await fetch(`${gw.url}/api/sessions/project-x`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { messages: Array<{ role: string }> };
      assert.ok(msgsA.messages.length >= 2);
      assert.equal(msgsB.messages.length, 0);

      // Logout clears session cookie
      const logoutRes = await fetch(`${gw.url}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookieA } });
      assert.equal(logoutRes.status, 200);
      assert.match(logoutRes.headers.get('set-cookie') ?? '', /Max-Age=0/);
    } finally {
      await gw.close();
      bot.db.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('handles Google OAuth endpoints, ID token verification, and PWA routes', async () => {
    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';

    const ws = tmpWorkspace();
    const bot = await createDoomBot({ workspaceDir: ws, gateway: { port: 0 } });
    const gw = await startGatewayServer(bot, { renderControlUi: () => renderControlUi('Doom Bot') });
    const origFetch = globalThis.fetch;

    try {
      // /api/auth/me reports googleEnabled
      const me0 = await origFetch(`${gw.url}/api/auth/me`).then((r) => r.json()) as { authenticated: boolean; googleEnabled: boolean };
      assert.equal(me0.authenticated, false);
      assert.equal(me0.googleEnabled, true);

      // /api/auth/google redirects to Google with CSRF state cookie
      const loginRes = await origFetch(`${gw.url}/api/auth/google`, { redirect: 'manual' });
      assert.equal(loginRes.status, 302);
      const loc = loginRes.headers.get('location') ?? '';
      assert.match(loc, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
      assert.match(loc, /client_id=test-client\.apps\.googleusercontent\.com/);
      assert.match(loginRes.headers.get('set-cookie') ?? '', /doom_oauth_state=/);

      // Stub Google tokeninfo endpoint for POST /api/auth/google/token
      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
          const idTok = new URL(u).searchParams.get('id_token');
          const exp = Math.floor(Date.now() / 1000) + 3600;
          if (idTok === 'bad-aud') {
            return new Response(JSON.stringify({ sub: '1', email: 'x@example.com', email_verified: 'true', aud: 'wrong', exp }), { status: 200 });
          }
          return new Response(JSON.stringify({
            sub: '987654',
            email: 'vishnu@example.com',
            email_verified: 'true',
            name: 'Vishnu',
            picture: 'https://example.com/v.png',
            aud: 'test-client.apps.googleusercontent.com',
            iss: 'https://accounts.google.com',
            exp,
          }), { status: 200 });
        }
        return origFetch(input, init);
      };

      const badRes = await origFetch(`${gw.url}/api/auth/google/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'bad-aud' }),
      });
      assert.equal(badRes.status, 500);

      const goodRes = await origFetch(`${gw.url}/api/auth/google/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'valid-token' }),
      });
      assert.equal(goodRes.status, 200);
      const setCookie = goodRes.headers.get('set-cookie') ?? '';
      assert.match(setCookie, /doom_session=/);
      const sessionPair = setCookie.split(';')[0]!;

      const me1 = await origFetch(`${gw.url}/api/auth/me`, {
        headers: { Cookie: sessionPair },
      }).then((r) => r.json()) as { authenticated: boolean; user: SessionUser };
      assert.equal(me1.authenticated, true);
      assert.equal(me1.user.id, 'google:987654');
      assert.equal(me1.user.email, 'vishnu@example.com');

      // PWA routes
      const manifestRes = await origFetch(`${gw.url}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      const manifest = await manifestRes.json() as { name: string; display: string };
      assert.equal(manifest.name, 'Doom Bot');
      assert.equal(manifest.display, 'standalone');

      const swRes = await origFetch(`${gw.url}/sw.js`);
      assert.equal(swRes.status, 200);
      const swText = await swRes.text();
      assert.match(swText, /CACHE_NAME/);
      assert.match(swText, /\/api\//);

      // UI shell includes PWA + auth + session switcher + offline outbox and zero openclaw jargon
      const html = await origFetch(`${gw.url}/`).then((r) => r.text());
      assert.match(html, /manifest\.webmanifest/);
      assert.match(html, /\/sw\.js/);
      assert.match(html, /newSessionBtn/);
      assert.match(html, /offlineBanner/);
      assert.match(html, /doom:outbox:/);
      assert.doesNotMatch(html, /openclaw/i);
    } finally {
      globalThis.fetch = origFetch;
      if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
      await gw.close();
      bot.db.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
