import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  createDoomBot,
  defineChannel,
  defineJob,
  definePlugin,
  defineRoute,
  defineTool,
  parseHeartbeatIntents,
} from '../dist/index.js';

describe('sdk/plugins & scheduler & gateway', () => {
  it('plugs an external app into Doom Bot with tools, skill, route, channel, and job', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-gw-'));
    const bot = createDoomBot({
      workspaceDir: dir,
      gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' },
    });

    const notes: string[] = [];
    let channelReply = '';
    let jobRuns = 0;

    const appPlugin = definePlugin({
      name: 'test-notes-app',
      version: '1.0.0',
      description: 'Pluggable notes app',
      tools: [
        defineTool({
          name: 'notes_add',
          description: 'Add a quick note',
          scope: 'external',
          risk: 'low',
          inputSchema: z.object({ text: z.string() }),
          execute: ({ text }) => {
            notes.push(text);
            return { ok: true, count: notes.length };
          },
        }),
      ],
      skills: [
        {
          name: 'notes-skill',
          description: 'Helps manage notes',
          tags: ['notes'],
          triggers: ['note'],
          instructions: 'Call notes_add.',
        },
      ],
      channels: [
        defineChannel({
          name: 'in-memory-chat',
          start: async (onMessage) => {
            const res = await onMessage({
              channel: 'in-memory-chat',
              sessionId: 'u1',
              text: 'hello from plugin channel',
            });
            channelReply = res.text;
          },
        }),
      ],
      routes: [
        defineRoute({
          method: 'GET',
          path: '/plugins/notes',
          handler: (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ notes }));
          },
        }),
      ],
      jobs: [
        defineJob({
          name: 'notes-ping',
          intervalMs: 1,
          run: () => {
            jobRuns++;
          },
        }),
      ],
    });

    await bot.use(appPlugin);
    assert.match(channelReply, /hello from plugin channel/);

    // Trigger proactive heartbeat tick
    fs.writeFileSync(
      path.join(dir, 'HEARTBEAT.md'),
      '# HEARTBEAT.md\n<!-- comment -->\n- Check status now\n',
      'utf8',
    );
    assert.deepEqual(parseHeartbeatIntents(bot.identity.readFile('HEARTBEAT.md')), ['Check status now']);
    const triggered = await bot.scheduler.tick(0);
    assert.equal(triggered, 2);
    assert.equal(jobRuns, 1);

    // Direct tool execution
    await bot.tools.executeDirect('notes_add', { text: 'Ship Doom Bot' }, {
      sessionId: 's1',
      workspaceDir: dir,
      callSource: 'plugin',
    });

    // Gateway HTTP + SSE tests
    const gw = await bot.startGateway();
    try {
      const health = await fetch(`${gw.url}/api/health`).then((r) => r.json() as Promise<any>);
      assert.equal(health.ok, true);
      assert.equal(health.plugins, 1);

      const pluginRoute = await fetch(`${gw.url}/plugins/notes`).then((r) => r.json() as Promise<any>);
      assert.deepEqual(pluginRoute.notes, ['Ship Doom Bot']);

      const chat = await fetch(`${gw.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'http-1', prompt: 'ping gateway' }),
      }).then((r) => r.json() as Promise<any>);
      assert.match(chat.text, /ping gateway/);

      const sseResp = await fetch(`${gw.url}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sse-1', prompt: 'stream me' }),
      });
      const sseText = await sseResp.text();
      assert.match(sseText, /event: delta/);
      assert.match(sseText, /event: done/);

      // Unload cleanly removes plugin tool, skill, route, and job
      await bot.plugins.unload('test-notes-app');
      assert.equal(bot.plugins.list().length, 0);
      assert.equal(bot.tools.get('notes_add'), undefined);
      const afterUnload = await fetch(`${gw.url}/plugins/notes`);
      assert.equal(afterUnload.status, 404);
    } finally {
      await bot.close();
    }
  });
});
