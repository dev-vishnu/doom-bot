import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveConfig } from '../dist/core/config.js';
import { EventBus } from '../dist/core/event-bus.js';
import { bootstrapWorkspace } from '../dist/workspace/bootstrap.js';
import { IdentityLoader } from '../dist/workspace/identity.js';
import { MemoryEngine } from '../dist/workspace/memory.js';
import { SkillRegistry } from '../dist/workspace/skills.js';
import { PolicyEngine } from '../dist/policy/engine.js';
import { ToolRegistry } from '../dist/tools/registry.js';
import { createBuiltinTools } from '../dist/tools/builtins.js';
import { resolveLanguageModel } from '../dist/providers/resolver.js';
import { SessionStore } from '../dist/runtime/session-store.js';
import { ContextAssembler } from '../dist/runtime/context-assembler.js';
import { DoomAgent } from '../dist/runtime/agent.js';

function setupRuntime(maxSessionMessages = 20) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-rt-'));
  bootstrapWorkspace(dir);
  const config = resolveConfig({ workspaceDir: dir, maxSessionMessages }, {});
  const bus = new EventBus();
  const identity = new IdentityLoader(dir);
  const memory = new MemoryEngine(dir, bus);
  const skills = new SkillRegistry(dir);
  const policy = new PolicyEngine(config.policy, bus);
  const tools = new ToolRegistry(policy, bus);
  for (const t of createBuiltinTools({ memory })) tools.register(t);
  const sessions = new SessionStore(dir, config.maxSessionMessages, bus);
  const assembler = new ContextAssembler({ identity, memory, skills, maxChars: config.maxContextChars });
  const model = resolveLanguageModel(config.model);
  const agent = new DoomAgent({ config, model, sessions, assembler, tools, memory, eventBus: bus });
  return { dir, bus, memory, sessions, agent };
}

describe('runtime/DoomAgent (Vercel AI SDK v7)', () => {
  it('streams text deltas and executes multi-step tool calls end-to-end', async () => {
    const { bus, memory, sessions, agent } = setupRuntime();
    const deltas: string[] = [];

    const writeRes = await agent.run({
      sessionId: 'alpha',
      prompt: 'remember: Ship doom-bot with Vercel AI SDK v7',
      onDelta: (d) => deltas.push(d),
    });

    assert.equal(writeRes.steps, 2);
    assert.ok(deltas.length > 0);
    assert.match(writeRes.text, /Tool result/);
    assert.equal(memory.stats().longTerm, 1);

    const recallRes = await agent.run({
      sessionId: 'alpha',
      prompt: 'recall Vercel AI SDK',
    });
    assert.equal(recallRes.steps, 2);
    assert.match(recallRes.text, /Ship doom-bot/);

    // Verify full multi-step history persisted to JSONL
    const persisted = sessions.getMessages('alpha');
    assert.ok(persisted.length >= 4);

    const eventTypes = bus.recent(100).map((e) => e.type);
    assert.ok(eventTypes.includes('context.built'));
    assert.ok(eventTypes.includes('policy.decision'));
    assert.ok(eventTypes.includes('tool.call'));
    assert.ok(eventTypes.includes('tool.result'));
    assert.ok(eventTypes.includes('turn.end'));
  });

  it('compacts long sessions and flushes a snapshot to daily memory', async () => {
    const { memory, sessions, agent } = setupRuntime(6);
    for (let i = 0; i < 6; i++) {
      await agent.run({ sessionId: 'compact-test', prompt: `turn number ${i}` });
    }
    assert.ok(sessions.getMessages('compact-test').length <= 6);
    assert.ok(memory.stats().daily >= 1);
  });

  it('serializes concurrent turns per session safely', async () => {
    const { agent, sessions } = setupRuntime();
    const [a, b] = await Promise.all([
      agent.run({ sessionId: 'same', prompt: 'first' }),
      agent.run({ sessionId: 'same', prompt: 'second' }),
    ]);
    assert.match(a.text, /first/);
    assert.match(b.text, /second/);
    assert.equal(sessions.getMessages('same').length, 4);
  });
});
