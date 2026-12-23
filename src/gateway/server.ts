import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateText } from 'ai';
import {
  buildGoogleAuthUrl,
  createOAuthState,
  exchangeGoogleCodeForUser,
  resolveGoogleOAuthConfig,
  resolveRedirectUri,
  verifyGoogleIdToken,
} from '../auth/google.js';
import {
  buildCookie,
  createSessionToken,
  getSessionFromRequest,
  isHttpsRequest,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  SESSION_COOKIE_NAME,
  type SessionUser,
} from '../auth/session.js';
import type { ProviderKind } from '../core/types.js';
import { decryptSecret, deriveUserVaultKey, resolveVaultKey } from '../db/crypto.js';
import type { DoomBot } from '../harness.js';
import { resolveLanguageModel } from '../providers/resolver.js';
import { formatProviderError } from '../runtime/agent.js';
import { renderServiceWorker, renderWebManifest } from './pwa.js';

const EDITABLE_WORKSPACE_FILES = new Set([
  'SOUL.md',
  'AGENTS.md',
  'USER.md',
  'MEMORY.md',
  'HEARTBEAT.md',
]);

export interface GatewayOptions {
  renderControlUi?: () => string;
}

export interface RunningGateway {
  server: http.Server;
  url: string;
  port: number;
  close: () => Promise<void>;
}

export type GatewayRequestHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;

/**
 * Creates a reusable HTTP + SSE request handler shared by both the standalone
 * `node:http` Gateway server and serverless runtimes (e.g. Vercel Functions).
 */
export function createGatewayHandler(
  bot: DoomBot,
  options: GatewayOptions = {},
): GatewayRequestHandler {
  const { host, port, corsOrigin, apiToken } = bot.config.gateway;
  const masterKey = resolveVaultKey(bot.config.workspaceDir);
  const googleAuth = resolveGoogleOAuthConfig();

  const sendJson = (
    res: http.ServerResponse,
    status: number,
    payload: unknown,
    extraHeaders?: Record<string, string | string[]>,
  ): void => {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Doom-Key-Envelope',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(body);
  };

  const getUser = (req: http.IncomingMessage): SessionUser | null => {
    return getSessionFromRequest(req, masterKey);
  };

  const resolveUserId = (req: http.IncomingMessage): string => {
    return getUser(req)?.id ?? 'local';
  };

  /**
   * Restores a user-bound AES-256-GCM encrypted key envelope on stateless
   * serverless hosts (e.g. Vercel multi-instance /tmp) if this instance has no
   * active key stored locally for `userId`.
   * Bound via deriveUserVaultKey(masterKey, userId) so cross-user replay fails.
   */
  const restoreEnvelopeIfNeeded = (req: http.IncomingMessage, userId: string): void => {
    if (bot.db.getActiveApiKey(userId)) return;
    const raw = req.headers['x-doom-key-envelope'];
    const headerVal = Array.isArray(raw) ? raw[0] : raw;
    if (!headerVal) return;
    try {
      const env = JSON.parse(Buffer.from(headerVal, 'base64').toString('utf8')) as {
        userId?: string;
        provider: ProviderKind;
        model: string;
        baseURL?: string;
        ciphertext: string;
        iv: string;
        authTag: string;
      };
      if (env.userId && env.userId !== userId) return;
      const derivedKey = deriveUserVaultKey(masterKey, userId);
      const apiKey = decryptSecret(
        { ciphertext: env.ciphertext, iv: env.iv, authTag: env.authTag },
        derivedKey,
      );
      bot.db.saveApiKey({
        userId,
        provider: env.provider,
        model: env.model,
        baseURL: env.baseURL,
        apiKey,
        activate: true,
      });
      if (userId === 'local') bot.reloadModel();
    } catch {
      // Ignore invalid or mismatched-user envelopes.
    }
  };

  const makeEnvelope = (id: string, userId: string): string | undefined => {
    const raw = bot.db.getRawKeyRow(id, userId);
    if (!raw) return undefined;
    return Buffer.from(
      JSON.stringify({
        userId,
        provider: String(raw.provider),
        model: String(raw.model),
        baseURL: raw.base_url ? String(raw.base_url) : undefined,
        ciphertext: String(raw.ciphertext),
        iv: String(raw.iv),
        authTag: String(raw.auth_tag),
      }),
      'utf8',
    ).toString('base64');
  };

  const readJsonBody = async (req: http.IncomingMessage): Promise<unknown> => {
    const maybeParsed = (req as http.IncomingMessage & { body?: unknown }).body;
    if (maybeParsed !== undefined && maybeParsed !== null) {
      return typeof maybeParsed === 'string' ? JSON.parse(maybeParsed) : maybeParsed;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    return JSON.parse(raw);
  };

  const isAuthorized = (req: http.IncomingMessage): boolean => {
    if (!apiToken) return true;
    if (getUser(req)) return true;
    const header = req.headers.authorization;
    return header === `Bearer ${apiToken}`;
  };

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Doom-Key-Envelope',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      });
      res.end();
      return;
    }

    try {
      // Embedded web UI & PWA offline shell
      if (method === 'GET' && pathname === '/') {
        const html =
          options.renderControlUi?.() ??
          '<!doctype html><html><body><h1>Doom Bot</h1><p>API ready at <code>/api/health</code>.</p></body></html>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (method === 'GET' && pathname === '/manifest.webmanifest') {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
        res.end(renderWebManifest(bot.config.name));
        return;
      }
      if (method === 'GET' && pathname === '/sw.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(renderServiceWorker());
        return;
      }

      // ── Google OAuth 2.0 Authentication ─────────────────────────────────
      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = getUser(req);
        sendJson(res, 200, {
          authenticated: Boolean(user),
          user,
          googleEnabled: Boolean(googleAuth),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/google') {
        if (!googleAuth) {
          sendJson(res, 501, {
            error: 'Google login is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
          });
          return;
        }
        const state = createOAuthState();
        const redirectUri = resolveRedirectUri(req, googleAuth);
        const authUrl = buildGoogleAuthUrl({
          clientId: googleAuth.clientId,
          redirectUri,
          state,
        });
        res.writeHead(302, {
          Location: authUrl,
          'Set-Cookie': buildCookie(OAUTH_STATE_COOKIE_NAME, state, {
            maxAge: 600,
            secure: isHttpsRequest(req),
          }),
        });
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/google/callback') {
        if (!googleAuth) {
          res.writeHead(302, { Location: '/?auth_error=not_configured' });
          res.end();
          return;
        }
        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');
        const cookies = parseCookies(req);
        const expectedState = cookies[OAUTH_STATE_COOKIE_NAME];

        if (!code || !state || !expectedState || state !== expectedState) {
          res.writeHead(302, { Location: '/?auth_error=invalid_state' });
          res.end();
          return;
        }

        try {
          const redirectUri = resolveRedirectUri(req, googleAuth);
          const user = await exchangeGoogleCodeForUser({
            code,
            clientId: googleAuth.clientId,
            clientSecret: googleAuth.clientSecret,
            redirectUri,
          });
          bot.db.upsertUser(user);
          const token = createSessionToken(user, masterKey);
          const secure = isHttpsRequest(req);
          res.writeHead(302, {
            Location: '/',
            'Set-Cookie': [
              buildCookie(SESSION_COOKIE_NAME, token, { maxAge: 60 * 60 * 24 * 30, secure }),
              buildCookie(OAUTH_STATE_COOKIE_NAME, '', { maxAge: 0, secure }),
            ],
          });
          res.end();
        } catch (err) {
          const reason = encodeURIComponent((err as Error).message.slice(0, 120));
          res.writeHead(302, { Location: `/?auth_error=${reason}` });
          res.end();
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/google/token') {
        if (!googleAuth) {
          sendJson(res, 501, { error: 'Google login is not configured.' });
          return;
        }
        const body = (await readJsonBody(req)) as { idToken?: string };
        if (!body.idToken) {
          sendJson(res, 400, { error: 'Missing idToken' });
          return;
        }
        const user = await verifyGoogleIdToken(body.idToken, googleAuth.clientId);
        bot.db.upsertUser(user);
        const token = createSessionToken(user, masterKey);
        sendJson(
          res,
          200,
          { ok: true, user },
          {
            'Set-Cookie': buildCookie(SESSION_COOKIE_NAME, token, {
              maxAge: 60 * 60 * 24 * 30,
              secure: isHttpsRequest(req),
            }),
          },
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': buildCookie(SESSION_COOKIE_NAME, '', {
              maxAge: 0,
              secure: isHttpsRequest(req),
            }),
          },
        );
        return;
      }

      // Auth guard for protected /api/* routes (if apiToken is configured)
      if (pathname.startsWith('/api/') && pathname !== '/api/health' && !isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: sign in or provide a Bearer token' });
        return;
      }

      const userId = resolveUserId(req);

      // Health & diagnostics
      if (method === 'GET' && pathname === '/api/health') {
        restoreEnvelopeIfNeeded(req, userId);
        const active = bot.getActiveProviderInfo(userId);
        sendJson(res, 200, {
          ok: true,
          name: bot.config.name,
          userId,
          authenticated: userId !== 'local',
          googleEnabled: Boolean(googleAuth),
          provider: active.provider,
          model: active.model,
          providerSource: active.source,
          keyHint: active.keyHint,
          tools: bot.tools.list().length,
          skills: bot.skills.list().length,
          plugins: bot.plugins.list().length,
          memory: bot.memory.stats(),
          sqliteMemories: bot.db.memoryCount(userId),
          storedKeys: bot.db.listApiKeys(userId).length,
          sessions: bot.db.listUserSessions(userId).length || bot.sessions.listSessions().length,
          subagents: bot.subAgents.getLimits(),
          tasks: bot.tasks.list().length,
          jobs: bot.scheduler.listJobs().length,
          uptimeMs: Math.round(process.uptime() * 1000),
        });
        return;
      }

      // Standard non-streaming chat (per-user isolated!)
      if (method === 'POST' && pathname === '/api/chat') {
        restoreEnvelopeIfNeeded(req, userId);
        const body = (await readJsonBody(req)) as { prompt?: string; sessionId?: string };
        if (!body.prompt || typeof body.prompt !== 'string') {
          sendJson(res, 400, { error: 'Missing required string field: prompt' });
          return;
        }
        const reply = await bot.runAsUser(userId, { prompt: body.prompt, sessionId: body.sessionId });
        sendJson(res, 200, reply);
        return;
      }

      // Instant SSE streaming chat (per-user isolated!)
      if (method === 'POST' && pathname === '/api/chat/stream') {
        restoreEnvelopeIfNeeded(req, userId);
        const body = (await readJsonBody(req)) as { prompt?: string; sessionId?: string };
        if (!body.prompt || typeof body.prompt !== 'string') {
          sendJson(res, 400, { error: 'Missing required string field: prompt' });
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': corsOrigin,
        });

        const controller = new AbortController();
        req.on('close', () => controller.abort());

        const sendEvent = (event: string, data: unknown): void => {
          if (res.writableEnded) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        try {
          const reply = await bot.runAsUser(userId, {
            prompt: body.prompt,
            sessionId: body.sessionId,
            signal: controller.signal,
            onDelta: (delta) => sendEvent('delta', { delta }),
          });
          sendEvent('done', reply);
        } catch (err) {
          sendEvent('error', { error: formatProviderError(err) });
        } finally {
          res.end();
        }
        return;
      }

      // ── Per-User Encrypted API Key Vault ────────────────────────────────
      if (method === 'GET' && pathname === '/api/keys') {
        restoreEnvelopeIfNeeded(req, userId);
        sendJson(res, 200, {
          userId,
          keys: bot.db.listApiKeys(userId),
          active: bot.getActiveProviderInfo(userId),
        });
        return;
      }
      if (method === 'POST' && pathname === '/api/keys/models') {
        const body = (await readJsonBody(req)) as {
          id?: string;
          provider?: ProviderKind;
          apiKey?: string;
          baseURL?: string;
        };
        const stored = body.id ? bot.db.getDecryptedApiKey(body.id, userId) : undefined;
        const provider = stored?.provider ?? body.provider;
        const apiKey = stored?.apiKey ?? body.apiKey;
        const baseURL = stored?.baseURL ?? body.baseURL;

        if (!provider || !apiKey) {
          sendJson(res, 400, { error: 'Provide either a saved key id or provider + apiKey' });
          return;
        }

        const models = await fetchProviderModels(provider, apiKey, baseURL);
        sendJson(res, 200, { ok: true, provider, models });
        return;
      }
      if (method === 'POST' && pathname === '/api/keys/test') {
        restoreEnvelopeIfNeeded(req, userId);
        const body = (await readJsonBody(req)) as {
          id?: string;
          provider?: ProviderKind;
          apiKey?: string;
          model?: string;
          baseURL?: string;
        };
        const stored = body.id
          ? bot.db.getDecryptedApiKey(body.id, userId)
          : bot.db.getActiveApiKey(userId);
        const provider = body.provider ?? stored?.provider;
        const apiKey = body.apiKey ?? stored?.apiKey;
        const model = body.model ?? stored?.model;
        const baseURL = body.baseURL ?? stored?.baseURL;

        if (!provider || !apiKey || !model) {
          sendJson(res, 400, { ok: false, error: 'Missing provider, model, or apiKey to test' });
          return;
        }

        const startedAt = performance.now();
        try {
          const lm = resolveLanguageModel({ provider, model, apiKey, baseURL });
          const resTest = await generateText({
            model: lm,
            prompt: 'Reply with exactly: OK',
            maxOutputTokens: 16,
          });
          sendJson(res, 200, {
            ok: true,
            provider,
            model,
            latencyMs: Math.round(performance.now() - startedAt),
            reply: resTest.text.trim(),
          });
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            provider,
            model,
            latencyMs: Math.round(performance.now() - startedAt),
            error: formatProviderError(err),
          });
        }
        return;
      }
      if (method === 'POST' && pathname === '/api/keys') {
        const body = (await readJsonBody(req)) as {
          provider?: ProviderKind;
          apiKey?: string;
          model?: string;
          label?: string;
          baseURL?: string;
          activate?: boolean;
        };
        if (!body.provider || !body.apiKey || !body.model) {
          sendJson(res, 400, { error: 'Missing required fields: provider, model, apiKey' });
          return;
        }
        const allowedProviders = new Set<ProviderKind>(['openai', 'anthropic', 'google', 'openai-compatible', 'mock']);
        if (!allowedProviders.has(body.provider)) {
          sendJson(res, 400, { error: `Unsupported provider: ${body.provider}` });
          return;
        }
        const stored = bot.db.saveApiKey({
          userId,
          provider: body.provider,
          apiKey: body.apiKey,
          model: body.model,
          label: body.label,
          baseURL: body.baseURL,
          activate: body.activate !== false,
        });
        if (userId === 'local') bot.reloadModel();
        sendJson(res, 201, {
          key: stored,
          active: bot.getActiveProviderInfo(userId),
          envelope: makeEnvelope(stored.id, userId),
        });
        return;
      }
      const activateMatch = pathname.match(/^\/api\/keys\/([^/]+)\/activate$/);
      if (method === 'POST' && activateMatch) {
        const id = decodeURIComponent(activateMatch[1]!);
        const ok = bot.db.activateApiKey(id, userId);
        if (!ok) {
          sendJson(res, 404, { error: `Key not found: ${id}` });
          return;
        }
        if (userId === 'local') bot.reloadModel();
        sendJson(res, 200, {
          ok: true,
          active: bot.getActiveProviderInfo(userId),
          envelope: makeEnvelope(id, userId),
        });
        return;
      }
      if (method === 'DELETE' && pathname.startsWith('/api/keys/')) {
        const id = decodeURIComponent(pathname.slice('/api/keys/'.length));
        const ok = bot.db.deleteApiKey(id, userId);
        if (!ok) {
          sendJson(res, 404, { error: `Key not found: ${id}` });
          return;
        }
        if (userId === 'local') bot.reloadModel();
        sendJson(res, 200, { ok: true, deleted: id, active: bot.getActiveProviderInfo(userId) });
        return;
      }

      // ── Sub-Agents ──────────────────────────────────────────────────────
      if (method === 'GET' && pathname === '/api/subagents') {
        sendJson(res, 200, { subagents: bot.subAgents.list(), limits: bot.subAgents.getLimits() });
        return;
      }
      if (method === 'POST' && pathname === '/api/subagents/spawn') {
        restoreEnvelopeIfNeeded(req, userId);
        const body = (await readJsonBody(req)) as {
          role?: string;
          task?: string;
          parentSessionId?: string;
          background?: boolean;
        };
        if (!body.role || !body.task) {
          sendJson(res, 400, { error: 'Missing required fields: role, task' });
          return;
        }
        const scopedParent = userId === 'local'
          ? (body.parentSessionId ?? 'main')
          : `u:${userId}:${body.parentSessionId ?? 'main'}`;
        if (body.background) {
          const rec = bot.subAgents.spawnBackground({
            role: body.role,
            task: body.task,
            parentSessionId: scopedParent,
          });
          sendJson(res, 202, { subagent: rec });
          return;
        }
        const resSa = await bot.subAgents.spawn({
          role: body.role,
          task: body.task,
          parentSessionId: scopedParent,
        });
        sendJson(res, 200, { subagent: resSa });
        return;
      }
      const killMatch = pathname.match(/^\/api\/subagents\/([^/]+)\/kill$/);
      if (method === 'POST' && killMatch) {
        const id = decodeURIComponent(killMatch[1]!);
        sendJson(res, 200, { ok: bot.subAgents.kill(id), id });
        return;
      }

      // ── Autonomous Tasks & Goals ────────────────────────────────────────
      if (method === 'GET' && pathname === '/api/tasks') {
        sendJson(res, 200, { tasks: bot.tasks.list() });
        return;
      }
      if (method === 'POST' && pathname === '/api/tasks') {
        const body = (await readJsonBody(req)) as { title?: string; description?: string; dependsOn?: string[] };
        if (!body.title) {
          sendJson(res, 400, { error: 'Missing required field: title' });
          return;
        }
        const task = bot.tasks.create({ title: body.title, description: body.description, dependsOn: body.dependsOn });
        sendJson(res, 201, { task });
        return;
      }
      if (method === 'POST' && pathname === '/api/goals/run') {
        restoreEnvelopeIfNeeded(req, userId);
        const body = (await readJsonBody(req)) as { objective?: string; maxRetries?: number; maxParallel?: number };
        if (!body.objective) {
          sendJson(res, 400, { error: 'Missing required field: objective' });
          return;
        }
        const result = await bot.goals.runGoal({
          objective: body.objective,
          maxRetries: body.maxRetries,
          maxParallel: body.maxParallel,
        });
        sendJson(res, 200, result);
        return;
      }

      // ── Per-User Multi-Session Management ───────────────────────────────
      if (method === 'GET' && pathname === '/api/sessions') {
        const dbSessions = bot.db.listUserSessions(userId);
        if (dbSessions.length > 0 || userId !== 'local') {
          sendJson(res, 200, {
            sessions: dbSessions.map((s) => ({
              sessionId: s.id,
              title: s.title,
              messageCount: s.messageCount,
              updatedAt: s.updatedAt,
            })),
          });
          return;
        }
        sendJson(res, 200, { sessions: bot.sessions.listSessions() });
        return;
      }
      if (method === 'GET' && pathname.startsWith('/api/sessions/')) {
        const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
        const dbMsgs = bot.db.getUserSessionMessages(userId, id);
        if (dbMsgs.length > 0 || userId !== 'local') {
          sendJson(res, 200, { sessionId: id, messages: dbMsgs });
          return;
        }
        sendJson(res, 200, { sessionId: id, messages: bot.sessions.getMessages(id) });
        return;
      }
      if (method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
        const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
        const scopedId = userId === 'local' ? id : `u:${userId}:${id}`;
        bot.sessions.clear(scopedId);
        bot.db.deleteUserSession(userId, id);
        sendJson(res, 200, { ok: true, cleared: id });
        return;
      }

      // Registry inspection
      if (method === 'GET' && pathname === '/api/tools') {
        sendJson(res, 200, { tools: bot.tools.list() });
        return;
      }
      if (method === 'GET' && pathname === '/api/skills') {
        sendJson(res, 200, { skills: bot.skills.list() });
        return;
      }
      if (method === 'GET' && pathname === '/api/plugins') {
        sendJson(res, 200, { plugins: bot.plugins.list() });
        return;
      }

      // ── Per-User Hybrid Memory (SQLite FTS5 BM25) ───────────────────────
      if (method === 'GET' && pathname === '/api/memory') {
        const q = url.searchParams.get('q');
        if (q) {
          sendJson(res, 200, {
            results: bot.db.searchMemories(q, { limit: 12, userId }),
            engine: 'sqlite-fts5',
          });
        } else {
          const entries = userId === 'local'
            ? bot.memory.list().slice(-50)
            : bot.db.listMemories(userId, 50);
          sendJson(res, 200, {
            stats: { total: bot.db.memoryCount(userId) },
            entries,
            engine: 'sqlite-fts5',
          });
        }
        return;
      }
      if (method === 'POST' && pathname === '/api/memory') {
        const body = (await readJsonBody(req)) as {
          content?: string;
          tier?: 'daily' | 'long-term';
          tags?: string[];
        };
        if (!body.content) {
          sendJson(res, 400, { error: 'Missing content' });
          return;
        }
        if (userId === 'local') {
          const entry = bot.memory.remember({
            content: body.content,
            tier: body.tier ?? 'long-term',
            source: 'gateway-api',
            tags: body.tags ?? [],
          });
          sendJson(res, 201, { entry });
        } else {
          const entry = {
            id: `mem_${crypto.randomBytes(4).toString('hex')}`,
            tier: body.tier ?? ('long-term' as const),
            content: body.content.trim(),
            timestamp: new Date().toISOString(),
            source: 'user',
            tags: body.tags ?? [],
          };
          bot.db.upsertMemory(entry, undefined, userId);
          sendJson(res, 201, { entry });
        }
        return;
      }

      // ── Per-User Persona Docs (Markdown + SQLite) ───────────────────────
      if (pathname.startsWith('/api/workspace/')) {
        const fileName = decodeURIComponent(pathname.slice('/api/workspace/'.length));
        if (!EDITABLE_WORKSPACE_FILES.has(fileName)) {
          sendJson(res, 400, { error: `File "${fileName}" is not an editable workspace file` });
          return;
        }
        const typedName = fileName as 'SOUL.md' | 'AGENTS.md' | 'USER.md' | 'MEMORY.md' | 'HEARTBEAT.md';
        if (method === 'GET') {
          const content = userId === 'local'
            ? bot.identity.readFile(typedName)
            : (bot.db.getPersonalityDoc(typedName, userId) ?? bot.identity.readFile(typedName));
          sendJson(res, 200, { file: typedName, content });
          return;
        }
        if (method === 'PUT') {
          const body = (await readJsonBody(req)) as { content?: string };
          if (typeof body.content !== 'string') {
            sendJson(res, 400, { error: 'Missing string content' });
            return;
          }
          bot.db.savePersonalityDoc(typedName, body.content, userId);
          if (userId === 'local') {
            bot.identity.writeFile(typedName, body.content);
            if (typedName === 'MEMORY.md') {
              bot.memory.reload();
              bot.db.syncMemories(bot.memory.list(), 'local');
            }
          }
          sendJson(res, 200, { ok: true, file: typedName });
          return;
        }
      }

      // Event traces
      if (method === 'GET' && pathname === '/api/traces') {
        const limit = Number(url.searchParams.get('limit') ?? '100');
        sendJson(res, 200, { events: bot.eventBus.recent(Number.isFinite(limit) ? limit : 100) });
        return;
      }
      if (method === 'GET' && pathname === '/api/traces/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': corsOrigin,
        });
        const unsub = bot.eventBus.onAny((ev) => {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
        });
        req.on('close', () => {
          unsub();
          res.end();
        });
        return;
      }

      // Plugin-registered custom HTTP routes
      for (const route of bot.plugins.getRoutes()) {
        if (route.method === method && route.path === pathname) {
          const body = method === 'GET' || method === 'DELETE' ? undefined : await readJsonBody(req);
          await route.handler(req, res, { body, query: url.searchParams, url });
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
  };
}

/**
 * Hub-and-spoke HTTP + SSE Gateway control plane.
 * Built directly on `node:http` for minimal startup latency and zero framework bloat.
 */
export async function startGatewayServer(
  bot: DoomBot,
  options: GatewayOptions = {},
): Promise<RunningGateway> {
  const { host, port } = bot.config.gateway;
  const handler = createGatewayHandler(bot, options);
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const url = `http://${host}:${boundPort}`;

  return {
    server,
    url,
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function fetchProviderModels(
  provider: ProviderKind,
  apiKey: string,
  baseURL?: string,
): Promise<string[]> {
  if (provider === 'google') {
    const endpoint = `${(baseURL ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '')}/models?pageSize=100`;
    const res = await fetch(endpoint, { headers: { 'x-goog-api-key': apiKey } });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`[HTTP ${res.status}] ${text.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (json.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => String(m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean)
      .sort();
  }

  if (provider === 'openai' || provider === 'openai-compatible') {
    const root = (baseURL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
    const res = await fetch(`${root}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`[HTTP ${res.status}] ${text.slice(0, 300)}`);
    }
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    return (json.data ?? [])
      .map((m) => String(m.id ?? ''))
      .filter(Boolean)
      .sort();
  }

  if (provider === 'anthropic') {
    return ['claude-sonnet-4-0', 'claude-opus-4-1', 'claude-haiku-3-5'];
  }

  return ['mock-fast'];
}
