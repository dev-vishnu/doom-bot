import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapWorkspace } from '../dist/workspace/bootstrap.js';
import { IdentityLoader } from '../dist/workspace/identity.js';
import { MemoryEngine } from '../dist/workspace/memory.js';
import { SkillRegistry } from '../dist/workspace/skills.js';
import { EventBus } from '../dist/core/event-bus.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-ws-'));
}

describe('workspace/bootstrap & identity', () => {
  it('seeds markdown files idempotently and hot-reloads edits', () => {
    const dir = makeTempDir();
    const first = bootstrapWorkspace(dir);
    assert.ok(first.created.includes('SOUL.md'));
    assert.ok(first.created.includes('skills/workspace-digest/SKILL.md'));

    const loader = new IdentityLoader(dir);
    const id1 = loader.load();
    assert.match(id1.soul, /Doom Bot/);

    loader.writeFile('SOUL.md', '# Custom Soul\nMove fast and stay sharp.');
    const id2 = loader.load();
    assert.equal(id2.soul, '# Custom Soul\nMove fast and stay sharp.');

    const second = bootstrapWorkspace(dir);
    assert.equal(second.created.length, 0);
    assert.ok(second.existing.includes('SOUL.md'));
  });
});

describe('workspace/memory', () => {
  it('persists provenance metadata and ranks long-term + tagged recall higher', () => {
    const dir = makeTempDir();
    const bus = new EventBus();
    const memEvents: string[] = [];
    bus.on('memory.write', (e) => memEvents.push(e.payload.tier));

    const memory = new MemoryEngine(dir, bus);
    memory.remember({
      content: 'User prefers Vercel AI SDK v7 and TypeScript',
      tier: 'long-term',
      source: 'user',
      sessionId: 's1',
      tags: ['stack', 'ai-sdk'],
    });
    memory.remember({
      content: 'Discussed lunch menu briefly',
      tier: 'daily',
      source: 'chat',
    });

    assert.deepEqual(memEvents, ['long-term', 'daily']);

    const reloaded = new MemoryEngine(dir);
    const hits = reloaded.search('ai-sdk vercel stack');
    assert.ok(hits.length >= 1);
    assert.match(hits[0]!.entry.content, /Vercel AI SDK v7/);
    assert.equal(hits[0]!.entry.sessionId, 's1');
    assert.deepEqual(reloaded.stats(), { total: 2, longTerm: 1, daily: 1 });
  });
});

describe('workspace/skills', () => {
  it('discovers SKILL.md files, merges plugin skills, and matches triggers', () => {
    const dir = makeTempDir();
    bootstrapWorkspace(dir);

    const registry = new SkillRegistry(dir);
    registry.register({
      name: 'notes-manager',
      description: 'Manage quick notes inside the plugged-in app',
      tags: ['notes', 'todo'],
      triggers: ['create note', 'my notes'],
      instructions: 'Use notes_add or notes_list.',
      plugin: 'notes-app',
    });

    const list = registry.list();
    assert.equal(list.length, 2);

    const matchedDigest = registry.match('Give me a workspace status digest');
    assert.equal(matchedDigest[0]?.name, 'workspace-digest');

    const matchedNotes = registry.match('Please create note for launch checklist');
    assert.equal(matchedNotes[0]?.name, 'notes-manager');

    registry.unregisterByPlugin('notes-app');
    assert.equal(registry.list().length, 1);
  });
});
