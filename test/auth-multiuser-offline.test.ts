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
  hashPassword,
  renderControlUi,
  resolveVaultKey,
  SESSION_COOKIE_NAME,
  startGatewayServer,
  userIdFromEmail,
  verifyPassword,
  verifySessionToken,
  type SessionUser,
} from '../dist/index.js';

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doom-auth-test-'));
}

describe('Password hashing, session tokens & per-user key derivation', () => {
  it('hashes passwords with scrypt + unique salts and rejects wrong passwords', () => {
    const a = hashPassword('correct-horse-battery');
    const b = hashPassword('correct-horse-battery');
    assert.notEqual(a.salt, b.salt);
    assert.notEqual(a.hash, b.hash);
    assert.equal(verifyPassword('correct-horse-battery', a.hash, a.salt), true);
    assert.equal(verifyPassword('wrong-password', a.hash, a.salt), false);
    assert.equal(userIdFromEmail('Alice@Example.com'), userIdFromEmail('  alice@example.com '));
  });

  it('roundtrips valid signed session token and rejects tampered/expired tokens', () => {
    const secret = Buffer.alloc(32, 7);
    const user: SessionUser = {
      id: 'u_1234567890abcdef',
      email: 'alice@example.com',
      name: 'Alice Example',
    };

    const token = createSessionToken(user, secret, 3600);
    assert.deepEqual(verifySessionToken(token, secret), user);

    const [payload, sig] = token.split('.');
    assert.equal(verifySessionToken(`${payload}.${sig?.slice(0, -2)}xx`, secret), null);
    assert.equal(verifySessionToken(token, Buffer.alloc(32, 9)), null);
    assert.equal(verifySessionToken(createSessionToken(user, secret, -10), secret), null);
  });

  it('isolates AES-256-GCM ciphertexts cryptographically per user', () => {
    const master = Buffer.alloc(32, 42);
    const keyA = deriveUserVaultKey(master, 'u_alice');
    const keyB = deriveUserVaultKey(master, 'u_bob');
    assert.notDeepEqual(keyA, keyB);

    const enc = encryptSecret('AIzaSyUserASecret12345', keyA);
    assert.equal(decryptSecret(enc, keyA), 'AIzaSyUserASecret12345');
    assert.throws(() => decryptSecret(enc, keyB));
  });
});

describe('Email/password signup/login, multi-user isolation, and PWA routes', () => {
  it('supports signup, duplicate rejection, login, logout, persistent cookie, and strict per-user isolation', async () => {
    const ws = tmpWorkspace();
    const bot = await createDoomBot({ workspaceDir: ws, gateway: { port: 0 } });
    const gw = await startGatewayServer(bot, { renderControlUi: () => renderControlUi('Doom Bot') });
    const master = resolveVaultKey(ws);

    try {
      // Signup Alice
      const signupA = await fetch(`${gw.url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'Alice@Example.com', password: 'password123', name: 'Alice' }),
      });
      assert.equal(signupA.status, 201);
      const setCookieA = signupA.headers.get('set-cookie') ?? '';
      assert.match(setCookieA, /doom_session=/);
      assert.match(setCookieA, /HttpOnly/);
      assert.match(setCookieA, /Max-Age=2592000/);
      const cookieA = setCookieA.split(';')[0]!;
      const bodyA = (await signupA.json()) as { user: SessionUser };
      assert.equal(bodyA.user.email, 'alice@example.com');

      // Duplicate signup rejected (409)
      const dupRes = await fetch(`${gw.url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
      });
      assert.equal(dupRes.status, 409);

      // Short password rejected (400)
      const shortRes = await fetch(`${gw.url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'short@example.com', password: '123' }),
      });
      assert.equal(shortRes.status, 400);

      // Wrong password rejected (401)
      const badLogin = await fetch(`${gw.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com', password: 'wrong-password' }),
      });
      assert.equal(badLogin.status, 401);

      // Valid login returns persistent cookie and same user ID
      const goodLogin = await fetch(`${gw.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
      });
      assert.equal(goodLogin.status, 200);
      const loginData = (await goodLogin.json()) as { user: SessionUser };
      assert.equal(loginData.user.id, bodyA.user.id);

      // Signup Bob
      const signupB = await fetch(`${gw.url}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'bobpassword99', name: 'Bob' }),
      });
      assert.equal(signupB.status, 201);
      const cookieB = (signupB.headers.get('set-cookie') ?? '').split(';')[0]!;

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
      const keysA = await fetch(`${gw.url}/api/keys`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { keys: Array<{ label: string }> };
      const keysB = await fetch(`${gw.url}/api/keys`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { keys: Array<{ label: string }> };
      assert.deepEqual(keysA.keys.map((k) => k.label), ['Alice Key']);
      assert.deepEqual(keysB.keys.map((k) => k.label), ['Bob Key']);

      // Alice cannot activate or delete Bob's key
      assert.equal(
        (await fetch(`${gw.url}/api/keys/${saveB.key.id}/activate`, { method: 'POST', headers: { Cookie: cookieA } })).status,
        404,
      );
      assert.equal(
        (await fetch(`${gw.url}/api/keys/${saveB.key.id}`, { method: 'DELETE', headers: { Cookie: cookieA } })).status,
        404,
      );

      // Cross-user encrypted envelope replay fails for Charlie
      const userC: SessionUser = { id: 'u_charlie', email: 'charlie@example.com', name: 'Charlie' };
      const cookieC = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken(userC, master))}`;
      const keysC = await fetch(`${gw.url}/api/keys`, {
        headers: { Cookie: cookieC, 'X-Doom-Key-Envelope': saveA.envelope },
      }).then((r) => r.json()) as { keys: unknown[] };
      assert.equal(keysC.keys.length, 0);

      // Remove keys so chat falls back to mock provider cleanly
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
      const memA = await fetch(`${gw.url}/api/memory?q=espresso`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { results: unknown[] };
      const memB = await fetch(`${gw.url}/api/memory?q=espresso`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { results: unknown[] };
      assert.equal(memA.results.length, 1);
      assert.equal(memB.results.length, 0);

      // Per-user persona docs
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

      const msgsA = await fetch(`${gw.url}/api/sessions/project-x`, { headers: { Cookie: cookieA } }).then((r) => r.json()) as { messages: unknown[] };
      const msgsB = await fetch(`${gw.url}/api/sessions/project-x`, { headers: { Cookie: cookieB } }).then((r) => r.json()) as { messages: unknown[] };
      assert.ok(msgsA.messages.length >= 2);
      assert.equal(msgsB.messages.length, 0);

      // Logout clears session cookie
      const logoutRes = await fetch(`${gw.url}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookieA } });
      assert.equal(logoutRes.status, 200);
      assert.match(logoutRes.headers.get('set-cookie') ?? '', /Max-Age=0/);

      // PWA routes & UI checks
      const manifestRes = await fetch(`${gw.url}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      const swRes = await fetch(`${gw.url}/sw.js`);
      assert.equal(swRes.status, 200);
      const html = await fetch(`${gw.url}/`).then((r) => r.text());
      assert.match(html, /authModal/);
      assert.match(html, /\/api\/auth\/signup/);
      assert.match(html, /\/api\/auth\/login/);
      assert.match(html, /manifest\.webmanifest/);
      assert.match(html, /\/sw\.js/);
      assert.match(html, /offlineBanner/);
      assert.doesNotMatch(html, /openclaw/i);
      assert.doesNotMatch(html, /GOOGLE_CLIENT_ID/);
    } finally {
      await gw.close();
      bot.db.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
