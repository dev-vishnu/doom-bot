import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyEngine } from '../dist/policy/engine.js';
import { ToolRegistry } from '../dist/tools/registry.js';
import { createBuiltinTools } from '../dist/tools/builtins.js';
import { MemoryEngine } from '../dist/workspace/memory.js';
import { EventBus } from '../dist/core/event-bus.js';
import { resolveConfig } from '../dist/core/config.js';
import { PathEscapeError, PolicyDeniedError } from '../dist/core/errors.js';

describe('policy/engine', () => {
  it('blocks shell_exec by default and enforces glob deny rules', async () => {
    const cfg = resolveConfig({}, {});
    const bus = new EventBus();
    const policy = new PolicyEngine(cfg.policy, bus);

    const execDecision = policy.evaluate({ name: 'shell_exec', scope: 'exec', risk: 'high' });
    assert.equal(execDecision.action, 'deny');

    await assert.rejects(
      () => policy.enforce({ name: 'shell_exec', scope: 'exec', risk: 'high' }, 's1', {}),
      PolicyDeniedError,
    );

    const custom = new PolicyEngine({
      ...cfg.policy,
      rules: [{ tool: 'danger_*', action: 'deny', reason: 'blocked in prod' }],
      allowedScopes: ['read', 'write', 'memory', 'external'],
    });
    assert.equal(custom.evaluate({ name: 'danger_drop_db', scope: 'external', risk: 'low' }).action, 'deny');
  });

  it('invokes approval handler when risk exceeds ceiling', async () => {
    const cfg = resolveConfig({}, {});
    const policy = new PolicyEngine({
      ...cfg.policy,
      allowedScopes: ['read', 'write', 'external'],
      maxRiskWithoutApproval: 'medium',
    });

    const asked: string[] = [];
    policy.setApprovalHandler((req) => {
      asked.push(req.tool);
      return req.tool === 'deploy_preview';
    });

    const ok = await policy.enforce({ name: 'deploy_preview', scope: 'external', risk: 'high' }, 's1', {});
    assert.equal(ok.action, 'ask');
    assert.deepEqual(asked, ['deploy_preview']);

    await assert.rejects(
      () => policy.enforce({ name: 'deploy_prod', scope: 'external', risk: 'critical' }, 's1', {}),
      PolicyDeniedError,
    );
  });
});

describe('tools/registry & builtins', () => {
  it('reads/writes inside workspace, blocks traversal, and exposes AI SDK ToolSet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-tools-'));
    const cfg = resolveConfig({ workspaceDir: dir }, {});
    const bus = new EventBus();
    const policy = new PolicyEngine(cfg.policy, bus);
    const memory = new MemoryEngine(dir, bus);
    const registry = new ToolRegistry(policy, bus);

    for (const t of createBuiltinTools({ memory })) {
      registry.register(t);
    }

    const ctx = { sessionId: 's1', workspaceDir: dir, callSource: 'agent' as const };
    const written = await registry.executeDirect('fs_write', { filePath: 'notes/hi.txt', content: 'hello doom' }, ctx);
    assert.equal((written as { ok: boolean }).ok, true);

    const read = await registry.executeDirect('fs_read', { filePath: 'notes/hi.txt' }, ctx);
    assert.equal((read as { content: string }).content, 'hello doom');

    const search = await registry.executeDirect('fs_search', { query: 'DOOM' }, ctx);
    assert.equal((search as { hits: unknown[] }).hits.length, 1);

    await assert.rejects(
      () => registry.executeDirect('fs_read', { filePath: '../../etc/passwd' }, ctx),
      PathEscapeError,
    );

    const sdkTools = registry.toAiSdkTools(ctx);
    assert.ok('fs_read' in sdkTools);
    assert.ok('memory_recall' in sdkTools);
    const deniedResult = await (sdkTools.shell_exec as any).execute({ command: 'echo', args: ['hi'] }, { toolCallId: 'tc1', messages: [] });
    assert.equal(deniedResult.denied, true);
  });
});
