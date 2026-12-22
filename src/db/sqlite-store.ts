import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryEntry, ProviderKind } from '../core/types.js';
import { decryptSecret, encryptSecret, resolveVaultKey } from './crypto.js';

export interface StoredKeyMetadata {
  id: string;
  provider: ProviderKind;
  label: string;
  model: string;
  baseURL?: string;
  keyHint: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedProviderKey extends StoredKeyMetadata {
  apiKey: string;
}

export interface HybridSearchHit {
  entry: MemoryEntry;
  score: number;
  bm25Rank?: number;
  vectorRank?: number;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Modern local-first agent database built on Node.js 22 native `node:sqlite`.
 *
 * Stores:
 * 1. `api_keys`         — AES-256-GCM encrypted provider API keys (never plaintext!)
 * 2. `memories` + FTS5  — BM25 full-text + optional vector hybrid memory with RRF
 * 3. `personality_docs` — Synced snapshots of SOUL.md, AGENTS.md, USER.md, HEARTBEAT.md
 */
export class DoomDatabase {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly vaultKey: Buffer;

  constructor(options: { workspaceDir: string; dbPath?: string; vaultKey?: Buffer }) {
    this.dbPath = options.dbPath ?? path.join(path.resolve(options.workspaceDir), 'doom.db');
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.vaultKey = options.vaultKey ?? resolveVaultKey(options.workspaceDir);
    this.db = new DatabaseSync(this.dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        model TEXT NOT NULL,
        base_url TEXT,
        ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        key_hint TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        session_id TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        embedding_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        content,
        tags,
        content='memories',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags_json);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES ('delete', old.rowid, old.content, old.tags_json);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, tags) VALUES ('delete', old.rowid, old.content, old.tags_json);
        INSERT INTO memories_fts(rowid, content, tags) VALUES (new.rowid, new.content, new.tags_json);
      END;

      CREATE TABLE IF NOT EXISTS personality_docs (
        name TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  // ── Encrypted API Key Vault ─────────────────────────────────────────────

  saveApiKey(input: {
    provider: ProviderKind;
    apiKey: string;
    model: string;
    label?: string;
    baseURL?: string;
    activate?: boolean;
  }): StoredKeyMetadata {
    const trimmedKey = input.apiKey.trim();
    if (!trimmedKey) {
      throw new Error('API key cannot be empty.');
    }

    const id = `key_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const enc = encryptSecret(trimmedKey, this.vaultKey);
    const shouldActivate = input.activate !== false;

    if (shouldActivate) {
      this.db.prepare('UPDATE api_keys SET is_active = 0').run();
    }

    const label = input.label?.trim() || `${input.provider} (${input.model})`;
    this.db
      .prepare(
        `INSERT INTO api_keys (id, provider, label, model, base_url, ciphertext, iv, auth_tag, key_hint, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.provider,
        label,
        input.model,
        input.baseURL ?? null,
        enc.ciphertext,
        enc.iv,
        enc.authTag,
        enc.keyHint,
        shouldActivate ? 1 : 0,
        now,
        now,
      );

    return {
      id,
      provider: input.provider,
      label,
      model: input.model,
      baseURL: input.baseURL,
      keyHint: enc.keyHint,
      isActive: shouldActivate,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Lists stored API keys with masked hints ONLY — plaintext never leaves the DB layer.
   */
  listApiKeys(): StoredKeyMetadata[] {
    const rows = this.db
      .prepare('SELECT id, provider, label, model, base_url, key_hint, is_active, created_at, updated_at FROM api_keys ORDER BY is_active DESC, updated_at DESC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      provider: String(r.provider) as ProviderKind,
      label: String(r.label),
      model: String(r.model),
      baseURL: r.base_url ? String(r.base_url) : undefined,
      keyHint: String(r.key_hint),
      isActive: Number(r.is_active) === 1,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  getActiveApiKey(): DecryptedProviderKey | undefined {
    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE is_active = 1 LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.decryptRow(row);
  }

  getDecryptedApiKey(id: string): DecryptedProviderKey | undefined {
    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.decryptRow(row);
  }

  activateApiKey(id: string): boolean {
    const exists = this.db.prepare('SELECT id FROM api_keys WHERE id = ?').get(id);
    if (!exists) return false;
    this.db.prepare('UPDATE api_keys SET is_active = 0').run();
    this.db
      .prepare('UPDATE api_keys SET is_active = 1, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
    return true;
  }

  deleteApiKey(id: string): boolean {
    const info = this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
    return Number(info.changes ?? 0) > 0;
  }

  /** Raw ciphertext accessor for security verification tests. */
  getRawKeyRow(id: string): Record<string, unknown> | undefined {
    return this.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  }

  private decryptRow(row: Record<string, unknown>): DecryptedProviderKey {
    const apiKey = decryptSecret(
      {
        ciphertext: String(row.ciphertext),
        iv: String(row.iv),
        authTag: String(row.auth_tag),
      },
      this.vaultKey,
    );
    return {
      id: String(row.id),
      provider: String(row.provider) as ProviderKind,
      label: String(row.label),
      model: String(row.model),
      baseURL: row.base_url ? String(row.base_url) : undefined,
      keyHint: String(row.key_hint),
      isActive: Number(row.is_active) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      apiKey,
    };
  }

  // ── Hybrid Memory (SQLite FTS5 BM25 + optional Vector RRF) ─────────────

  upsertMemory(entry: MemoryEntry, embedding?: number[]): void {
    this.db
      .prepare(
        `INSERT INTO memories (id, tier, content, source, session_id, tags_json, embedding_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           tags_json = excluded.tags_json,
           embedding_json = COALESCE(excluded.embedding_json, memories.embedding_json)`,
      )
      .run(
        entry.id,
        entry.tier,
        entry.content,
        entry.source,
        entry.sessionId ?? null,
        JSON.stringify(entry.tags ?? []),
        embedding ? JSON.stringify(embedding) : null,
        entry.timestamp,
      );
  }

  syncMemories(entries: MemoryEntry[]): void {
    for (const entry of entries) {
      this.upsertMemory(entry);
    }
  }

  /**
   * Hybrid recall combining SQLite FTS5 BM25 ranking with optional cosine
   * vector similarity using Reciprocal Rank Fusion (RRF, k=60).
   */
  searchMemories(query: string, options: { limit?: number; queryEmbedding?: number[] } = {}): HybridSearchHit[] {
    const limit = options.limit ?? 6;
    const ftsQuery = query
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length > 1)
      .map((t) => `"${t}"*`)
      .join(' OR ');

    const bm25Ranks = new Map<string, number>();
    const entryMap = new Map<string, MemoryEntry>();

    if (ftsQuery) {
      const ftsRows = this.db
        .prepare(
          `SELECT m.*, bm25(memories_fts) AS rank_score
           FROM memories_fts f
           JOIN memories m ON m.rowid = f.rowid
           WHERE memories_fts MATCH ?
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .all(ftsQuery, limit * 3) as Array<Record<string, unknown>>;

      ftsRows.forEach((row, idx) => {
        const entry = rowToMemoryEntry(row);
        entryMap.set(entry.id, entry);
        bm25Ranks.set(entry.id, idx + 1);
      });
    }

    const vectorRanks = new Map<string, number>();
    if (options.queryEmbedding && options.queryEmbedding.length > 0) {
      const vecRows = this.db
        .prepare('SELECT * FROM memories WHERE embedding_json IS NOT NULL')
        .all() as Array<Record<string, unknown>>;

      const scored = vecRows
        .map((row) => {
          const entry = rowToMemoryEntry(row);
          const emb = JSON.parse(String(row.embedding_json)) as number[];
          return { entry, sim: cosineSimilarity(options.queryEmbedding!, emb) };
        })
        .filter((item) => item.sim > 0.1)
        .sort((a, b) => b.sim - a.sim)
        .slice(0, limit * 3);

      scored.forEach((item, idx) => {
        entryMap.set(item.entry.id, item.entry);
        vectorRanks.set(item.entry.id, idx + 1);
      });
    }

    if (entryMap.size === 0 && !ftsQuery) {
      const recent = this.db
        .prepare('SELECT * FROM memories ORDER BY created_at DESC LIMIT ?')
        .all(limit) as Array<Record<string, unknown>>;
      return recent.map((row, idx) => ({
        entry: rowToMemoryEntry(row),
        score: Number((1 - idx * 0.05).toFixed(4)),
      }));
    }

    const k = 60;
    const hits: HybridSearchHit[] = [];
    for (const [id, entry] of entryMap.entries()) {
      const bRank = bm25Ranks.get(id);
      const vRank = vectorRanks.get(id);
      let score = 0;
      if (bRank !== undefined) score += 1 / (k + bRank);
      if (vRank !== undefined) score += 1 / (k + vRank);
      if (entry.tier === 'long-term') score *= 1.25;
      hits.push({
        entry,
        score: Number(score.toFixed(6)),
        bm25Rank: bRank,
        vectorRank: vRank,
      });
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  memoryCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM memories').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // ── Personality Docs (SOUL/AGENTS/USER/HEARTBEAT synced snapshots) ─────

  savePersonalityDoc(name: string, content: string): void {
    this.db
      .prepare(
        `INSERT INTO personality_docs (name, content, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
      )
      .run(name, content, new Date().toISOString());
  }

  getPersonalityDoc(name: string): string | undefined {
    const row = this.db
      .prepare('SELECT content FROM personality_docs WHERE name = ?')
      .get(name) as { content: string } | undefined;
    return row?.content;
  }

  close(): void {
    this.db.close();
  }
}

function rowToMemoryEntry(row: Record<string, unknown>): MemoryEntry {
  return {
    id: String(row.id),
    tier: String(row.tier) as 'daily' | 'long-term',
    content: String(row.content),
    source: String(row.source),
    sessionId: row.session_id ? String(row.session_id) : undefined,
    tags: JSON.parse(String(row.tags_json ?? '[]')) as string[],
    timestamp: String(row.created_at),
  };
}
