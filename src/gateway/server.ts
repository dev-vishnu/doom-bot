import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DoomBot } from '../harness.js';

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

/**
 * Hub-and-spoke HTTP + SSE Gateway control plane.
 * Built directly on `node:http` for minimal startup latency and zero framework bloat.
 */
export async function startGatewayServer(
  bot: DoomBot,
  options: GatewayOptions = {},
): Promise<RunningGateway> {
  const { host, port, corsOrigin, apiToken } = bot.config.gateway;

  const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  };

  const readJsonBody = async (req: http.IncomingMessage): Promise<unknown> => {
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
    const header = req.headers.authorization;
    return header === `Bearer ${apiToken}`;
  };

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      });
      res.end();
      return;
    }

    try {
      // Embedded Control UI
      if (method === 'GET' && pathname === '/') {
        const html =
          options.renderControlUi?.() ??
          '<!doctype html><html><body><h1>Doom Bot Gateway</h1><p>API ready at <code>/api/health</code>.</p></body></html>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (pathname.startsWith('/api/') && pathname !== '/api/health' && !isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid Bearer token' });
        return;
      }

      // Health & diagnostics
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          name: bot.config.name,
          provider: bot.config.model.provider,
          model: bot.config.model.model,
          tools: bot.tools.list().length,
          skills: bot.skills.list().length,
          plugins: bot.plugins.list().length,
          memory: bot.memory.stats(),
          sessions: bot.sessions.listSessions().length,
          jobs: bot.scheduler.listJobs().length,
          uptimeMs: Math.round(process.uptime() * 1000),
        });
        return;
      }

      // Standard non-streaming chat
      if (method === 'POST' && pathname === '/api/chat') {
        const body = (await readJsonBody(req)) as { prompt?: string; sessionId?: string };
        if (!body.prompt || typeof body.prompt !== 'string') {
          sendJson(res, 400, { error: 'Missing required string field: prompt' });
          return;
        }
        const reply = await bot.run({ prompt: body.prompt, sessionId: body.sessionId });
        sendJson(res, 200, reply);
        return;
      }

      // Instant SSE streaming chat
      if (method === 'POST' && pathname === '/api/chat/stream') {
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
          const reply = await bot.run({
            prompt: body.prompt,
            sessionId: body.sessionId,
            signal: controller.signal,
            onDelta: (delta) => sendEvent('delta', { delta }),
          });
          sendEvent('done', reply);
        } catch (err) {
          sendEvent('error', { error: (err as Error).message });
        } finally {
          res.end();
        }
        return;
      }

      // Sessions
      if (method === 'GET' && pathname === '/api/sessions') {
        sendJson(res, 200, { sessions: bot.sessions.listSessions() });
        return;
      }
      if (method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
        const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
        bot.sessions.clear(id);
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

      // Memory
      if (method === 'GET' && pathname === '/api/memory') {
        const q = url.searchParams.get('q');
        if (q) {
          sendJson(res, 200, { results: bot.memory.search(q, 10) });
        } else {
          sendJson(res, 200, { stats: bot.memory.stats(), entries: bot.memory.list().slice(-50) });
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
        const entry = bot.memory.remember({
          content: body.content,
          tier: body.tier ?? 'long-term',
          source: 'gateway-api',
          tags: body.tags ?? [],
        });
        sendJson(res, 201, { entry });
        return;
      }

      // Workspace Markdown live hot-reload editor
      if (pathname.startsWith('/api/workspace/')) {
        const fileName = decodeURIComponent(pathname.slice('/api/workspace/'.length));
        if (!EDITABLE_WORKSPACE_FILES.has(fileName)) {
          sendJson(res, 400, { error: `File "${fileName}" is not an editable workspace file` });
          return;
        }
        const typedName = fileName as 'SOUL.md' | 'AGENTS.md' | 'USER.md' | 'MEMORY.md' | 'HEARTBEAT.md';
        if (method === 'GET') {
          sendJson(res, 200, { file: typedName, content: bot.identity.readFile(typedName) });
          return;
        }
        if (method === 'PUT') {
          const body = (await readJsonBody(req)) as { content?: string };
          if (typeof body.content !== 'string') {
            sendJson(res, 400, { error: 'Missing string content' });
            return;
          }
          bot.identity.writeFile(typedName, body.content);
          if (typedName === 'MEMORY.md') bot.memory.reload();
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
