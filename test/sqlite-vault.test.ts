import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decryptSecret, encryptSecret, maskSecret } from '../dist/db/crypto.js';
import { DoomDatabase } from '../dist/db/sqlite-store.js';

describe('db/crypto (AES-256-GCM)', () => {
  it('encrypts, decrypts, masks, and rejects tampered ciphertext', () => {
    const key = crypto.randomBytes(32);
    const secret = 'sk-proj-super-secret-value-123456';
    const enc = encryptSecret(secret, key);

    assert.equal(enc.keyHint, maskSecret(secret));
    assert.ok(!enc.ciphertext.includes('super-secret'));
    assert.equal(decryptSecret(enc, key), secret);

    const tampered = { ...enc, ciphertext: Buffer.from('corrupted').toString('base64') };
    assert.throws(() => decryptSecret(tampered, key));
  });
});

describe('db/DoomDatabase (SQLite FTS5 + Encrypted Vault)', () => {
  it('encrypts API keys in SQLite, never exposes plaintext in list(), and supports activate/delete', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-db-'));
    const db = new DoomDatabase({ workspaceDir: dir });

    const saved = db.saveApiKey({
      provider: 'openai',
      apiKey: 'sk-live-secret-9876543210',
      model: 'gpt-4.1-mini',
      label: 'Primary OpenAI',
    });

    assert.equal(saved.isActive, true);
    assert.equal(saved.keyHint, 'sk-l…3210');

    // Verify raw SQLite row stores ONLY ciphertext — NO plaintext
    const raw = db.getRawKeyRow(saved.id);
    assert.ok(raw);
    assert.ok(!String(raw.ciphertext).includes('sk-live-secret'));
    assert.ok(raw.iv && raw.auth_tag);

    // listApiKeys never returns apiKey property
    const list = db.listApiKeys();
    assert.equal(list.length, 1);
    assert.equal('apiKey' in list[0]!, false);

    // Internal vault decryption recovers exact secret
    const active = db.getActiveApiKey();
    assert.equal(active?.apiKey, 'sk-live-secret-9876543210');

    // Second key becomes active; delete removes it cleanly
    const second = db.saveApiKey({
      provider: 'anthropic',
      apiKey: 'sk-ant-api03-abcdef123456',
      model: 'claude-sonnet-4-0',
    });
    assert.equal(db.getActiveApiKey()?.id, second.id);
    assert.equal(db.activateApiKey(saved.id), true);
    assert.equal(db.getActiveApiKey()?.id, saved.id);
    assert.equal(db.deleteApiKey(second.id), true);
    assert.equal(db.listApiKeys().length, 1);

    db.close();
  });

  it('performs hybrid FTS5 BM25 + vector RRF search and persists personality snapshots', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-fts-'));
    const db = new DoomDatabase({ workspaceDir: dir });

    db.upsertMemory(
      {
        id: 'm1',
        tier: 'long-term',
        content: 'User builds Doom Bot using Vercel AI SDK and TypeScript',
        source: 'user',
        tags: ['stack', 'typescript'],
        timestamp: new Date().toISOString(),
      },
      [0.9, 0.1, 0.0],
    );
    db.upsertMemory(
      {
        id: 'm2',
        tier: 'daily',
        content: 'Ordered espresso before coding',
        source: 'chat',
        tags: ['coffee'],
        timestamp: new Date().toISOString(),
      },
      [0.0, 0.9, 0.1],
    );

    const ftsHits = db.searchMemories('vercel typescript');
    assert.equal(ftsHits[0]?.entry.id, 'm1');
    assert.ok(ftsHits[0]?.bm25Rank === 1);

    const hybridHits = db.searchMemories('ai sdk', { queryEmbedding: [0.95, 0.05, 0.0] });
    assert.equal(hybridHits[0]?.entry.id, 'm1');
    assert.ok(hybridHits[0]?.bm25Rank !== undefined);
    assert.ok(hybridHits[0]?.vectorRank === 1);

    db.savePersonalityDoc('SOUL.md', '# Custom DB Soul\nFast and sharp.');
    assert.equal(db.getPersonalityDoc('SOUL.md'), '# Custom DB Soul\nFast and sharp.');

    db.close();
  });
});
