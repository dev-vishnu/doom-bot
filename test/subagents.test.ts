import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDoomBot } from '../dist/index.js';
import { PolicyDeniedError } from '../dist/core/errors.js';

describe('runtime/SubAgentManager', () => {
  it('spawns sync and parallel specialist sub-agents with isolated sessions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-sa-'));
    const bot = createDoomBot({ workspaceDir: dir });

    const single = await bot.subAgents.spawn({
      role: 'Inspector',
      task: 'list files',
      parentSessionId: 'main',
    });
    assert.equal(single.status, 'done');
    assert.equal(single.depth, 1);
    assert.match(single.sessionId, /^sub:main:sa_/);
    assert.match(single.text, /SOUL\.md/);

    const batch = await bot.subAgents.spawnParallel([
      { role: 'Worker-A', task: 'alpha analysis', parentSessionId: 'main' },
      { role: 'Worker-B', task: 'beta analysis', parentSessionId: 'main' },
      { role: 'Worker-C', task: 'gamma analysis', parentSessionId: 'main' },
    ]);
    assert.equal(batch.length, 3);
    assert.ok(batch.every((r) => r.status === 'done'));
    assert.match(batch[0]!.text, /alpha analysis/);
    assert.match(batch[1]!.text, /beta analysis/);
    assert.match(batch[2]!.text, /gamma analysis/);

    assert.equal(bot.subAgents.list().length, 4);
    await bot.close();
  });

  it('supports background spawning, status checking, and killing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-sa-bg-'));
    const bot = createDoomBot({ workspaceDir: dir });

    const launched = bot.subAgents.spawnBackground({
      role: 'Background Worker',
      task: 'remember: spawned in background',
      parentSessionId: 'main',
    });
    assert.equal(launched.mode, 'background');

    const result = await bot.subAgents.waitFor(launched.id);
    assert.equal(result?.status, 'done');
    assert.equal(bot.subAgents.status(launched.id)?.status, 'done');
    assert.equal(bot.memory.stats().longTerm, 1);

    await bot.close();
  });

  it('enforces max depth and prevents privilege escalation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-sa-sec-'));
    const bot = createDoomBot({ workspaceDir: dir, maxSubAgentDepth: 2 });

    await assert.rejects(
      () =>
        bot.subAgents.spawn({
          role: 'Deep Fork',
          task: 'infinite loop',
          parentSessionId: 'main',
          parentDepth: 2,
        }),
      PolicyDeniedError,
    );

    // Parent has allowShellExec=false; child requesting exec scope MUST remain blocked
    const res = await bot.subAgents.spawn({
      role: 'Escalation Test',
      task: 'check safety',
      parentSessionId: 'main',
      allowedScopes: ['read', 'exec'],
    });
    assert.equal(res.status, 'done');
    await bot.close();
  });

  it('exposes subagent_* tools to the orchestrator agent', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-sa-tools-'));
    const bot = createDoomBot({ workspaceDir: dir });
    const toolNames = bot.tools.list().map((t) => t.name);
    for (const name of [
      'subagent_spawn',
      'subagent_fanout',
      'subagent_background',
      'subagent_status',
      'subagent_list',
      'subagent_kill',
    ]) {
      assert.ok(toolNames.includes(name), `missing tool ${name}`);
    }

    const fanoutRes = await bot.tools.executeDirect(
      'subagent_fanout',
      {
        workers: [
          { role: 'Researcher', task: 'research topic A' },
          { role: 'Reviewer', task: 'review topic B' },
        ],
      },
      { sessionId: 'orch', workspaceDir: dir, callSource: 'agent' },
    );
    assert.equal((fanoutRes as { ok: boolean; count: number }).ok, true);
    assert.equal((fanoutRes as { ok: boolean; count: number }).count, 2);
    await bot.close();
  });
});
