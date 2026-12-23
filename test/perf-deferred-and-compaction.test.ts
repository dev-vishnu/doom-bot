import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { ModelMessage } from 'ai';
import {
  buildCompactionSummary,
  createDoomBot,
  pruneMessagesForModel,
  SessionStore,
} from '../dist/index.js';

function tmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doom-perf-test-'));
}

describe('Deferred tool loading & policy pruning', () => {
  it('prunes denied tools and defers non-core tools behind tool_search on simple prompts', async () => {
    const ws = tmpWorkspace();
    const bot = createDoomBot({ workspaceDir: ws });
    try {
      const ctx = { sessionId: 's1', workspaceDir: ws, callSource: 'agent' as const };
      const simpleSet = bot.tools.toAiSdkTools(ctx, {
        pruneDenied: true,
        deferTools: true,
        prompt: 'hello, how are you?',
      });

      // Denied shell_exec must not be sent at all
      assert.equal('shell_exec' in simpleSet, false);
      // Native AI SDK v7 tool_search must be attached
      assert.ok('tool_search' in simpleSet);

      const eagerNames = Object.entries(simpleSet)
        .filter(([, t]) => !(t as { deferLoading?: boolean }).deferLoading)
        .map(([n]) => n);
      const deferredNames = Object.entries(simpleSet)
        .filter(([, t]) => (t as { deferLoading?: boolean }).deferLoading)
        .map(([n]) => n);

      assert.ok(eagerNames.length <= 5, `Expected <=5 eager tools, got ${eagerNames.join(',')}`);
      assert.ok(deferredNames.length >= 10, `Expected >=10 deferred tools, got ${deferredNames.length}`);

      // Prompt mentioning subagents promotes subagent_* tools when opted in
      const subagentSet = bot.tools.toAiSdkTools(ctx, {
        pruneDenied: true,
        deferTools: true,
        promoteByPrompt: true,
        prompt: 'please spawn a subagent to research this',
      });
      assert.equal((subagentSet.subagent_spawn as { deferLoading?: boolean }).deferLoading, undefined);

      // Prompt mentioning write/file promotes fs_write when opted in
      const writeSet = bot.tools.toAiSdkTools(ctx, {
        pruneDenied: true,
        deferTools: true,
        promoteByPrompt: true,
        prompt: 'write a summary to a file',
      });
      assert.equal((writeSet.fs_write as { deferLoading?: boolean }).deferLoading, undefined);

      // Default mode keeps prefixHash and eager tool list 100% identical across turns
      const ctxEvents: Array<{ prefixHash?: string; toolsEager?: number; toolsDeferred?: number; memories: number }> = [];
      const unsub = bot.eventBus.on('context.built', (ev) => ctxEvents.push(ev.payload));
      await bot.run({ sessionId: 'cache-test', prompt: 'hello first turn' });
      bot.memory.remember({ content: 'User likes ultra-fast dark roast espresso', tier: 'long-term' });
      await bot.run({ sessionId: 'cache-test', prompt: 'what espresso do I like?' });
      unsub();
      assert.equal(ctxEvents.length, 2);
      assert.ok(ctxEvents[0]!.prefixHash);
      assert.equal(ctxEvents[0]!.prefixHash, ctxEvents[1]!.prefixHash);
      assert.equal(ctxEvents[0]!.toolsEager, ctxEvents[1]!.toolsEager);
      assert.ok(ctxEvents[1]!.memories >= 1);
    } finally {
      await bot.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe('Token-budget compaction & tool-result pruning', () => {
  it('prunes bulky old tool outputs while keeping recent messages verbatim', () => {
    const big = 'x'.repeat(1200);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'run tool' },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: '1', toolName: 'fs_read', output: { type: 'text', value: big } }],
      },
      { role: 'assistant', content: 'old answer' },
      { role: 'user', content: 'recent question' },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: '2', toolName: 'fs_read', output: { type: 'text', value: big } }],
      },
      { role: 'assistant', content: 'recent answer' },
    ];

    const pruned = pruneMessagesForModel(messages, { keepRecent: 3, maxToolResultChars: 300 });
    const oldOut = JSON.stringify((pruned[1] as { content: unknown }).content);
    const recentOut = JSON.stringify((pruned[4] as { content: unknown }).content);
    assert.match(oldOut, /pruned tool output/);
    assert.ok(oldOut.length < 300);
    assert.ok(recentOut.length > 1000);
  });

  it('compacts session by char budget even below maxMessages and summarizes cleanly', () => {
    const ws = tmpWorkspace();
    const store = new SessionStore(ws, 60, undefined, 2500);
    try {
      for (let i = 0; i < 6; i++) {
        store.append('s-budget', [
          { role: 'user', content: `Prompt ${i} ${'a'.repeat(400)}` },
          { role: 'assistant', content: `Reply ${i} ${'b'.repeat(400)}` },
        ]);
      }

      let summary = '';
      const compacted = store.compactIfNeeded('s-budget', (evicted) => {
        summary = buildCompactionSummary(evicted);
      });
      assert.equal(compacted, true);
      assert.ok(store.getMessages('s-budget').length < 12);
      assert.match(summary, /U: Prompt/);
      assert.match(summary, /A: Reply/);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
