import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDoomBot, renderControlUi } from '../dist/index.js';

describe('gateway/vault, subagents, goals, fts5 memory & UI', () => {
  it('encrypts API keys via HTTP, never returns plaintext, and activates/deletes safely', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-vui-'));
    const bot = createDoomBot({
      workspaceDir: dir,
      gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' },
    });
    const gw = await bot.startGateway({ renderControlUi: () => renderControlUi(bot.config.name) });

    try {
      // UI serves clean minimal tabs without marketing jargon
      const html = await fetch(`${gw.url}/`).then((r) => r.text());
      assert.match(html, />Keys</);
      assert.match(html, />Agents</);
      assert.match(html, />Goals</);
      assert.match(html, /gemini-3\.5-flash-lite/);
      assert.match(html, /mobile-toggle/);
      assert.doesNotMatch(html, /openclaw/i);

      // Store encrypted API key
      const created = await fetch(`${gw.url}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai',
          model: 'gpt-4.1-mini',
          label: 'Vault Test',
          apiKey: 'sk-test-never-leak-this-9999',
        }),
      }).then((r) => r.json() as Promise<any>);

      assert.equal(created.key.keyHint, 'sk-t…9999');
      assert.equal('apiKey' in created.key, false);
      assert.equal(created.active.source, 'vault');

      // Raw DB row has NO plaintext
      const rawRow = bot.db.getRawKeyRow(created.key.id);
      assert.ok(rawRow && !String(rawRow.ciphertext).includes('never-leak'));

      // GET /api/keys returns ONLY masked hints
      const listed = await fetch(`${gw.url}/api/keys`).then((r) => r.text());
      assert.ok(!listed.includes('never-leak'));

      // Delete fake OpenAI key -> both agent & subAgents fall back cleanly to mock/env
      await fetch(`${gw.url}/api/keys/${created.key.id}`, { method: 'DELETE' });
      assert.equal(bot.getActiveProviderInfo().source, 'env/config');

      // Spawn sub-agent via API
      const sa = await fetch(`${gw.url}/api/subagents/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'Analyst', task: 'list files' }),
      }).then((r) => r.json() as Promise<any>);
      assert.equal(sa.subagent.status, 'done');

      // Run autonomous goal via API
      const goal = await fetch(`${gw.url}/api/goals/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ objective: 'Verify API goal execution' }),
      }).then((r) => r.json() as Promise<any>);
      assert.equal(goal.status, 'done');

      // SQLite FTS5 search endpoint
      const mem = await fetch(`${gw.url}/api/memory?q=Verify%20API%20goal`).then((r) => r.json() as Promise<any>);
      assert.equal(mem.engine, 'sqlite-fts5');
      assert.ok(mem.results.length >= 1);

      // Personality hot-edit syncs into SQLite
      await fetch(`${gw.url}/api/workspace/SOUL.md`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '# Synced Soul\nDirect and fast.' }),
      });
      assert.equal(bot.db.getPersonalityDoc('SOUL.md'), '# Synced Soul\nDirect and fast.');
    } finally {
      await bot.close();
    }
  });
});
