import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createDoomBot, createMcpPlugin } from '../dist/index.js';

describe('plugins/mcp bridge', () => {
  it('connects to an HTTP MCP server, registers tools, calls them, and unloads cleanly', async () => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));

      if (body.method === 'notifications/initialized') {
        res.writeHead(204);
        res.end();
        return;
      }

      let result: unknown = {};
      if (body.method === 'initialize') {
        result = { protocolVersion: '2025-06-18', serverInfo: { name: 'mock-http-mcp' } };
      } else if (body.method === 'tools/list') {
        result = {
          tools: [{ name: 'add', description: 'Add two numbers', inputSchema: { type: 'object' } }],
        };
      } else if (body.method === 'tools/call') {
        const { a, b } = body.params.arguments as { a: number; b: number };
        result = { content: [{ type: 'text', text: String(a + b) }], sum: a + b };
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-mcp-http-'));
    const bot = createDoomBot({ workspaceDir: dir });

    try {
      await bot.use(
        createMcpPlugin({
          name: 'calc',
          transport: { type: 'http', url: `http://127.0.0.1:${port}/mcp` },
        }),
      );

      assert.ok(bot.tools.get('calc_add'));
      const res = (await bot.tools.executeDirect(
        'calc_add',
        { a: 19, b: 23 },
        { sessionId: 's1', workspaceDir: dir, callSource: 'agent' },
      )) as { sum: number };
      assert.equal(res.sum, 42);

      await bot.plugins.unload('mcp:calc');
      assert.equal(bot.tools.get('calc_add'), undefined);
    } finally {
      await bot.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('connects to a local stdio MCP server subprocess', async () => {
    const mockServerScript = `
      const readline = require('node:readline');
      const rl = readline.createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'notifications/initialized') return;
        let result = {};
        if (msg.method === 'initialize') result = { serverInfo: { name: 'mock-stdio' } };
        if (msg.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo text' }] };
        if (msg.method === 'tools/call') result = { echoed: msg.params.arguments.text };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
      });
    `;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-mcp-stdio-'));
    const bot = createDoomBot({ workspaceDir: dir });

    try {
      await bot.use(
        createMcpPlugin({
          name: 'echo',
          transport: { type: 'stdio', command: 'node', args: ['-e', mockServerScript] },
        }),
      );

      const res = (await bot.tools.executeDirect(
        'echo_echo',
        { text: 'hello mcp stdio' },
        { sessionId: 's1', workspaceDir: dir, callSource: 'agent' },
      )) as { echoed: string };
      assert.equal(res.echoed, 'hello mcp stdio');
    } finally {
      await bot.close();
    }
  });
});
