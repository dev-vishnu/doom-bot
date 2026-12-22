import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventBus } from '../dist/core/event-bus.js';
import { parseFrontmatter } from '../dist/core/frontmatter.js';
import { resolveWorkspacePath, isPathInsideWorkspace } from '../dist/core/path-guard.js';
import { resolveConfig } from '../dist/core/config.js';
import { PathEscapeError } from '../dist/core/errors.js';

describe('core/event-bus', () => {
  it('delivers typed events and preserves bounded ring buffer', () => {
    const bus = new EventBus(10);
    const seen: string[] = [];
    const unsub = bus.on('turn.start', (ev) => seen.push(ev.payload.prompt));

    for (let i = 0; i < 15; i++) {
      bus.emit('turn.start', { sessionId: 's1', prompt: `msg-${i}`, source: 'test' });
    }
    unsub();
    bus.emit('turn.start', { sessionId: 's1', prompt: 'after-unsub', source: 'test' });

    assert.equal(seen.length, 15);
    const recent = bus.recent(10);
    assert.equal(recent.length, 10);
    assert.equal((recent[0]?.payload as { prompt: string }).prompt, 'msg-6');
    assert.equal((recent[9]?.payload as { prompt: string }).prompt, 'after-unsub');
  });

  it('swallows listener errors so observers never crash the loop', () => {
    const bus = new EventBus();
    bus.on('turn.start', () => {
      throw new Error('boom');
    });
    const ev = bus.emit('turn.start', { sessionId: 's1', prompt: 'hi', source: 'test' });
    assert.equal(ev.type, 'turn.start');
  });
});

describe('core/frontmatter', () => {
  it('parses YAML frontmatter scalars, inline arrays, and bullet lists', () => {
    const md = `---
name: repo-triage
description: "Triage incoming issues"
enabled: true
priority: 3
tags: [github, triage]
triggers:
  - issue
  - bug report
---
# Repo Triage
Follow these exact steps.`;

    const parsed = parseFrontmatter<{
      name: string;
      description: string;
      enabled: boolean;
      priority: number;
      tags: string[];
      triggers: string[];
    }>(md);

    assert.equal(parsed.data.name, 'repo-triage');
    assert.equal(parsed.data.description, 'Triage incoming issues');
    assert.equal(parsed.data.enabled, true);
    assert.equal(parsed.data.priority, 3);
    assert.deepEqual(parsed.data.tags, ['github', 'triage']);
    assert.deepEqual(parsed.data.triggers, ['issue', 'bug report']);
    assert.equal(parsed.body, '# Repo Triage\nFollow these exact steps.');
  });
});

describe('core/path-guard', () => {
  it('allows paths inside workspace and blocks traversal', () => {
    const root = '/tmp/doom-workspace';
    assert.equal(resolveWorkspacePath(root, 'notes/todo.md'), path.resolve(root, 'notes/todo.md'));
    assert.equal(isPathInsideWorkspace(root, 'SOUL.md'), true);
    assert.equal(isPathInsideWorkspace(root, '../secret.txt'), false);
    assert.throws(() => resolveWorkspacePath(root, '../../etc/passwd'), PathEscapeError);
  });
});

describe('core/config', () => {
  it('applies safe defaults and infers provider from env', () => {
    const cfg = resolveConfig({}, {});
    assert.equal(cfg.name, 'Doom Bot');
    assert.equal(cfg.model.provider, 'mock');
    assert.equal(cfg.policy.allowShellExec, false);
    assert.equal(cfg.policy.allowPathEscape, false);

    const openaiCfg = resolveConfig({}, { OPENAI_API_KEY: 'sk-test' });
    assert.equal(openaiCfg.model.provider, 'openai');
  });
});
