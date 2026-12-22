import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDoomBot, createGatewayHandler, renderControlUi } from '../dist/index.js';

let cachedHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | null = null;

function getHandler() {
  if (cachedHandler) return cachedHandler;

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
 * Routes all HTTP/SSE traffic (Control UI, API Key Vault, Chat, Sub-Agents, Goals, Memory)
 * through the exact same handler used by the standalone Gateway server.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await getHandler()(req, res);
}
