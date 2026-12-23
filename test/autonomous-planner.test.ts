import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDoomBot } from '../dist/index.js';

describe('runtime/TaskStore & AutonomousRunner', () => {
  it('executes a dependency DAG wave-by-wave in parallel and persists results', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-goal-'));
    const bot = createDoomBot({ workspaceDir: dir });

    const result = await bot.goals.runGoal({
      objective: 'Ship v2 architecture',
      steps: [
        { key: 'research', title: 'Research options', description: 'Compare options', role: 'Researcher' },
        { key: 'benchmarks', title: 'Run benchmarks', description: 'Benchmark throughput', role: 'Benchmarker' },
        {
          key: 'synthesis',
          title: 'Write decision doc',
          description: 'Combine research and benchmarks',
          role: 'Architect',
          dependsOn: ['research', 'benchmarks'],
        },
      ],
    });

    assert.equal(result.status, 'done');
    assert.equal(result.completed, 3);
    assert.equal(result.failed, 0);
    assert.ok(bot.memory.list('long-term').some((m) => m.content.includes('Ship v2 architecture')));
    assert.equal(bot.tasks.list({ goalId: result.goalId }).length, 3);

    await bot.close();
  });

  it('retries failed verification with feedback and marks task done on pass', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-retry-'));
    const bot = createDoomBot({ workspaceDir: dir });
    let calls = 0;

    const result = await bot.goals.runGoal({
      objective: 'Verify self-correction loop',
      maxRetries: 2,
      verify: () => {
        calls++;
        if (calls === 1) return { passed: false, note: 'Missing edge case check' };
        return { passed: true, note: 'All checks passed' };
      },
    });

    assert.equal(calls, 2);
    assert.equal(result.status, 'done');
    assert.equal(result.tasks[0]?.attempts, 2);
    assert.equal(result.tasks[0]?.verificationNote, 'All checks passed');

    await bot.close();
  });
});
