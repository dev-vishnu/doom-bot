import type { IncomingMessage, ServerResponse } from 'node:http';

type HandlerFn = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

let cachedHandler: HandlerFn | null = null;

async function getHandler(): Promise<HandlerFn> {
  if (cachedHandler) return cachedHandler;

  const { createDoomBot, createGatewayHandler, renderControlUi } = await import('../dist/index.js');
  const isVercel = Boolean(process.env.VERCEL);
  const workspaceDir =
    process.env.DOOM_WORKSPACE ?? (isVercel ? '/tmp/doom-workspace' : './workspace');

  const bot = createDoomBot({
    name: process.env.DOOM_NAME ?? 'Doom Bot',
    workspaceDir,
  });

  cachedHandler = createGatewayHandler(bot, {
    renderControlUi: () => renderControlUi(bot.config.name),
  });
  return cachedHandler;
}

/**
 * Vercel Serverless Function entrypoint.
 * Uses lazy dynamic import so cold-start issues return structured JSON diagnostics
 * instead of silently crashing the function worker.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const fn = await getHandler();
    await fn(req, res);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('Doom Bot Vercel handler error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    res.end(
      JSON.stringify({
        ok: false,
        error: 'Doom Bot initialization failed on Vercel',
        message,
        ...(process.env.VERCEL_ENV !== 'production' && stack ? { stack } : {}),
      }),
    );
  }
}
