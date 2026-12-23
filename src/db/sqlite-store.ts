import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryEntry, ProviderKind } from '../core/types.js';
import { decryptSecret, deriveUserVaultKey, encryptSecret, resolveVaultKey } from './crypto.js';

export interface StoredUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface StoredKeyMetadata {
  id: string;
  userId: string;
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

export interface StoredSessionRecord {
  id: string;
  userId: string;
  title: string;
  messageCount: number;
  updatedAt: string;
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
 * Modern local-first agent database built on Node.js 22+ native `node:sqlite`.
 *
 * Multi-user isolation:
 * 1. `users`                 — Email/password user accounts (scrypt + salt)
 * 2. `api_keys`              — Per-user AES-256-GCM encrypted keys using HKDF/HMAC-derived per-user keys
 * 3. `memories` + FTS5       — Per-user BM25 full-text + optional vector hybrid memory with RRF
 * 4. `user_personality_docs` — Per-user SOUL/AGENTS/USER/HEARTBEAT docs
 * 5. `user_sessions`         — Per-user multi-session transcripts & titles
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

  private userEncryptionKey(userId: string): Buffer {
    return deriveUserVaultKey(this.vaultKey, userId);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        picture TEXT,
        password_hash TEXT,
        password_salt TEXT,
        created_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL DEFAULT 'local',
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
        user_id TEXT NOT NULL DEFAULT 'local',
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

      CREATE TABLE IF NOT EXISTS user_personality_docs (
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, name)
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        messages_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );
    `);

    // Idempotent upgrades for existing pre-multi-user DB files
    this.ensureColumn('users', 'password_hash', 'TEXT');
    this.ensureColumn('users', 'password_salt', 'TEXT');
    this.ensureColumn('api_keys', 'user_id', "TEXT NOT NULL DEFAULT 'local'");
    this.ensureColumn('memories', 'user_id', "TEXT NOT NULL DEFAULT 'local'");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id, updated_at DESC);
    `);
  }

  getMasterVaultKey(): Buffer {
    return this.vaultKey;
  }

  // ── Users ───────────────────────────────────────────────────────────────

  createUser(input: {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    passwordSalt: string;
  }): StoredUser {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, password_salt, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.email, input.name, input.passwordHash, input.passwordSalt, now, now);
    return this.getUser(input.id)!;
  }

  getUserByEmail(email: string): StoredUser | undefined {
    const row = this.db.prepare('SELECT id, email, name, picture, created_at, last_login_at FROM users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      picture: row.picture ? String(row.picture) : undefined,
      createdAt: String(row.created_at),
      lastLoginAt: String(row.last_login_at),
    };
  }

  getUserCredentialsByEmail(email: string): {
    user: StoredUser;
    passwordHash: string;
    passwordSalt: string;
  } | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as Record<string, unknown> | undefined;
    if (!row || !row.password_hash || !row.password_salt) return undefined;
    return {
      user: {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        picture: row.picture ? String(row.picture) : undefined,
        createdAt: String(row.created_at),
        lastLoginAt: String(row.last_login_at),
      },
      passwordHash: String(row.password_hash),
      passwordSalt: String(row.password_salt),
    };
  }

  touchUserLogin(id: string): void {
    this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  upsertUser(input: { id: string; email: string; name: string; picture?: string }): StoredUser {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, picture, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email,
           name = excluded.name,
           picture = COALESCE(excluded.picture, users.picture),
           last_login_at = excluded.last_login_at`,
      )
      .run(input.id, input.email, input.name, input.picture ?? null, now, now);

    return this.getUser(input.id)!;
  }

  getUser(id: string): StoredUser | undefined {
    const row = this.db.prepare('SELECT id, email, name, picture, created_at, last_login_at FROM users WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      picture: row.picture ? String(row.picture) : undefined,
      createdAt: String(row.created_at),
      lastLoginAt: String(row.last_login_at),
    };
  }

  // ── Per-User Encrypted API Key Vault ────────────────────────────────────

  saveApiKey(input: {
    userId?: string;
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

    const userId = input.userId?.trim() || 'local';
    const id = `key_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const enc = encryptSecret(trimmedKey, this.userEncryptionKey(userId));
    const shouldActivate = input.activate !== false;

    if (shouldActivate) {
      this.db.prepare('UPDATE api_keys SET is_active = 0 WHERE user_id = ?').run(userId);
    }

    const label = input.label?.trim() || `${input.provider} (${input.model})`;
    this.db
      .prepare(
        `INSERT INTO api_keys (id, user_id, provider, label, model, base_url, ciphertext, iv, auth_tag, key_hint, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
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
      userId,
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
  listApiKeys(userId = 'local'): StoredKeyMetadata[] {
    const rows = this.db
      .prepare(
        `SELECT id, user_id, provider, label, model, base_url, key_hint, is_active, created_at, updated_at
         FROM api_keys
         WHERE user_id = ?
         ORDER BY is_active DESC, updated_at DESC`,
      )
      .all(userId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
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

  getActiveApiKey(userId = 'local'): DecryptedProviderKey | undefined {
    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE user_id = ? AND is_active = 1 LIMIT 1')
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.decryptRow(row, userId);
  }

  getDecryptedApiKey(id: string, userId = 'local'): DecryptedProviderKey | undefined {
    const row = this.db
      .prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ?')
      .get(id, userId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.decryptRow(row, userId);
  }

  activateApiKey(id: string, userId = 'local'): boolean {
    const exists = this.db
      .prepare('SELECT id FROM api_keys WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!exists) return false;
    this.db.prepare('UPDATE api_keys SET is_active = 0 WHERE user_id = ?').run(userId);
    this.db
      .prepare('UPDATE api_keys SET is_active = 1, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(new Date().toISOString(), id, userId);
    return true;
  }

  deleteApiKey(id: string, userId = 'local'): boolean {
    const info = this.db
      .prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?')
      .run(id, userId);
    return Number(info.changes ?? 0) > 0;
  }

  /** Raw ciphertext accessor scoped by user for envelope export & security tests. */
  getRawKeyRow(id: string, userId?: string): Record<string, unknown> | undefined {
    if (userId) {
      return this.db
        .prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ?')
        .get(id, userId) as Record<string, unknown> | undefined;
    }
    return this.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  }

  private decryptRow(row: Record<string, unknown>, userId: string): DecryptedProviderKey {
    const rowUserId = String(row.user_id ?? userId);
    const apiKey = decryptSecret(
      {
        ciphertext: String(row.ciphertext),
        iv: String(row.iv),
        authTag: String(row.auth_tag),
      },
      this.userEncryptionKey(rowUserId),
    );
    return {
      id: String(row.id),
      userId: rowUserId,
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

  // ── Per-User Hybrid Memory (SQLite FTS5 BM25 + optional Vector RRF) ─────

  upsertMemory(entry: MemoryEntry, embedding?: number[], userId = 'local'): void {
    this.db
      .prepare(
        `INSERT INTO memories (id, user_id, tier, content, source, session_id, tags_json, embedding_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           tags_json = excluded.tags_json,
           embedding_json = COALESCE(excluded.embedding_json, memories.embedding_json)`,
      )
      .run(
        entry.id,
        userId,
        entry.tier,
        entry.content,
        entry.source,
        entry.sessionId ?? null,
        JSON.stringify(entry.tags ?? []),
        embedding ? JSON.stringify(embedding) : null,
        entry.timestamp,
      );
  }

  syncMemories(entries: MemoryEntry[], userId = 'local'): void {
    for (const entry of entries) {
      this.upsertMemory(entry, undefined, userId);
    }
  }

  listMemories(userId = 'local', limit = 50): MemoryEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToMemoryEntry).reverse();
  }

  searchMemories(
    query: string,
    options: { limit?: number; queryEmbedding?: number[]; userId?: string } = {},
  ): HybridSearchHit[] {
    const limit = options.limit ?? 6;
    const userId = options.userId ?? 'local';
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
           WHERE memories_fts MATCH ? AND m.user_id = ?
           ORDER BY rank_score ASC
           LIMIT ?`,
        )
        .all(ftsQuery, userId, limit * 3) as Array<Record<string, unknown>>;

      ftsRows.forEach((row, idx) => {
        const entry = rowToMemoryEntry(row);
        entryMap.set(entry.id, entry);
        bm25Ranks.set(entry.id, idx + 1);
      });
    }

    const vectorRanks = new Map<string, number>();
    if (options.queryEmbedding && options.queryEmbedding.length > 0) {
      const vecRows = this.db
        .prepare('SELECT * FROM memories WHERE user_id = ? AND embedding_json IS NOT NULL')
        .all(userId) as Array<Record<string, unknown>>;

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
        .prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(userId, limit) as Array<Record<string, unknown>>;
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

  memoryCount(userId?: string): number {
    if (userId) {
      const row = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM memories WHERE user_id = ?')
        .get(userId) as { cnt: number };
      return Number(row?.cnt ?? 0);
    }
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM memories').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // ── Per-User Personality Docs ───────────────────────────────────────────

  savePersonalityDoc(name: string, content: string, userId = 'local'): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_personality_docs (user_id, name, content, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, name) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
      )
      .run(userId, name, content, now);
    if (userId === 'local') {
      this.db
        .prepare(
          `INSERT INTO personality_docs (name, content, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(name) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
        )
        .run(name, content, now);
    }
  }

  getPersonalityDoc(name: string, userId = 'local'): string | undefined {
    const row = this.db
      .prepare('SELECT content FROM user_personality_docs WHERE user_id = ? AND name = ?')
      .get(userId, name) as { content: string } | undefined;
    if (row) return row.content;
    if (userId === 'local') {
      const legacy = this.db
        .prepare('SELECT content FROM personality_docs WHERE name = ?')
        .get(name) as { content: string } | undefined;
      return legacy?.content;
    }
    return undefined;
  }

  // ── Per-User Multi-Session History ──────────────────────────────────────

  saveUserSession(userId: string, sessionId: string, messages: unknown[], title?: string): void {
    const now = new Date().toISOString();
    const derivedTitle = title?.trim() || deriveSessionTitle(messages, sessionId);
    this.db
      .prepare(
        `INSERT INTO user_sessions (user_id, id, title, messages_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           title = COALESCE(excluded.title, user_sessions.title),
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at`,
      )
      .run(userId, sessionId, derivedTitle, JSON.stringify(messages), now);
  }

  listUserSessions(userId: string): StoredSessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT user_id, id, title, messages_json, updated_at
         FROM user_sessions
         WHERE user_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(userId) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      let count = 0;
      try {
        const parsed = JSON.parse(String(r.messages_json ?? '[]'));
        count = Array.isArray(parsed) ? parsed.length : 0;
      } catch {
        count = 0;
      }
      return {
        id: String(r.id),
        userId: String(r.user_id),
        title: String(r.title),
        messageCount: count,
        updatedAt: String(r.updated_at),
      };
    });
  }

  getUserSessionMessages(userId: string, sessionId: string): unknown[] {
    const row = this.db
      .prepare('SELECT messages_json FROM user_sessions WHERE user_id = ? AND id = ?')
      .get(userId, sessionId) as { messages_json: string } | undefined;
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.messages_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  deleteUserSession(userId: string, sessionId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM user_sessions WHERE user_id = ? AND id = ?')
      .run(userId, sessionId);
    return Number(info.changes ?? 0) > 0;
  }

  close(): void {
    this.db.close();
  }
}

function deriveSessionTitle(messages: unknown[], fallback: string): string {
  for (const m of messages) {
    const rec = m as { role?: string; content?: unknown };
    if (rec?.role === 'user' && typeof rec.content === 'string' && rec.content.trim()) {
      const clean = rec.content.trim().replace(/\s+/g, ' ');
      return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
    }
  }
  return fallback;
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
