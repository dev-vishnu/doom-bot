import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EventBus } from '../core/event-bus.js';
import type { MemoryEntry, MemorySearchResult } from '../core/types.js';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was',
  'one', 'our', 'out', 'has', 'have', 'with', 'this', 'that', 'from', 'they',
  'will', 'would', 'there', 'their', 'what', 'about', 'which', 'when', 'make',
  'like', 'into', 'just', 'over', 'such', 'also', 'than', 'then', 'them',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

function formatDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * File-first, tiered OpenClaw Memory Engine.
 * - Daily logs (`memory/YYYY-MM-DD.md`) record episodic observations.
 * - Long-term memory (`MEMORY.md`) stores curated, high-signal facts with provenance.
 * - In-memory index provides instant ranked lexical + tag + recency recall with zero DB setup.
 */
export class MemoryEngine {
  private readonly workspaceDir: string;
  private readonly memoryDir: string;
  private readonly longTermPath: string;
  private readonly eventBus?: EventBus;
  private entries: MemoryEntry[] = [];
  private loaded = false;

  constructor(workspaceDir: string, eventBus?: EventBus) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.memoryDir = path.join(this.workspaceDir, 'memory');
    this.longTermPath = path.join(this.workspaceDir, 'MEMORY.md');
    this.eventBus = eventBus;
  }

  ensureLoaded(): void {
    if (this.loaded) return;
    this.reload();
  }

  reload(): void {
    const entries: MemoryEntry[] = [];

    if (fs.existsSync(this.longTermPath)) {
      const content = fs.readFileSync(this.longTermPath, 'utf8');
      entries.push(...parseEntriesFromMarkdown(content, 'long-term', 'MEMORY.md'));
    }

    if (fs.existsSync(this.memoryDir)) {
      const files = fs
        .readdirSync(this.memoryDir)
        .filter((f) => f.endsWith('.md'))
        .sort();
      for (const file of files) {
        const content = fs.readFileSync(path.join(this.memoryDir, file), 'utf8');
        entries.push(...parseEntriesFromMarkdown(content, 'daily', `memory/${file}`));
      }
    }

    this.entries = entries;
    this.loaded = true;
  }

  remember(input: {
    content: string;
    tier?: 'daily' | 'long-term';
    source?: string;
    sessionId?: string;
    tags?: string[];
  }): MemoryEntry {
    this.ensureLoaded();
    const cleaned = input.content.trim();
    const tier = input.tier ?? 'daily';
    const tags = (input.tags ?? []).map((t) => t.toLowerCase().trim()).filter(Boolean);
    const entry: MemoryEntry = {
      id: `mem_${crypto.randomBytes(4).toString('hex')}`,
      tier,
      content: cleaned,
      timestamp: new Date().toISOString(),
      source: input.source ?? 'agent',
      sessionId: input.sessionId,
      tags,
    };

    const targetPath =
      tier === 'long-term'
        ? this.longTermPath
        : path.join(this.memoryDir, `${formatDateKey()}.md`);

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (!fs.existsSync(targetPath)) {
      const heading =
        tier === 'long-term'
          ? '# MEMORY.md — Long-Term Memory\n\n'
          : `# Daily Memory Log — ${formatDateKey()}\n\n`;
      fs.writeFileSync(targetPath, heading, 'utf8');
    }

    const meta = {
      id: entry.id,
      ts: entry.timestamp,
      src: entry.source,
      ...(entry.sessionId ? { sid: entry.sessionId } : {}),
      ...(entry.tags.length ? { tags: entry.tags } : {}),
    };
    const block = `- ${entry.content} <!-- doom:${JSON.stringify(meta)} -->\n`;
    fs.appendFileSync(targetPath, block, 'utf8');

    this.entries.push(entry);
    this.eventBus?.emit('memory.write', { tier, source: entry.source, tags: entry.tags });
    return entry;
  }

  search(query: string, limit = 6): MemorySearchResult[] {
    this.ensureLoaded();
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) {
      return this.entries
        .slice(-limit)
        .reverse()
        .map((entry, idx) => ({ entry, score: Math.max(0.1, 1 - idx * 0.05) }));
    }

    const now = Date.now();
    const scored: MemorySearchResult[] = [];

    for (const entry of this.entries) {
      const contentTokens = tokenize(entry.content);
      const tokenSet = new Set(contentTokens);
      const tagSet = new Set(entry.tags);

      let matches = 0;
      for (const qt of queryTokens) {
        if (tagSet.has(qt)) {
          matches += 2.2;
        } else if (tokenSet.has(qt)) {
          matches += 1.0;
        } else if (contentTokens.some((ct) => ct.startsWith(qt) || qt.startsWith(ct))) {
          matches += 0.5;
        }
      }

      if (matches === 0) continue;

      const tierBoost = entry.tier === 'long-term' ? 1.35 : 1.0;
      const ageDays = Math.max(0, (now - Date.parse(entry.timestamp)) / 86_400_000);
      const recencyBoost = 1 + Math.max(0, 0.35 - ageDays * 0.01);
      const score = Number(((matches / queryTokens.length) * tierBoost * recencyBoost).toFixed(4));
      scored.push({ entry, score });
    }

    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  list(tier?: 'daily' | 'long-term'): MemoryEntry[] {
    this.ensureLoaded();
    if (!tier) return [...this.entries];
    return this.entries.filter((e) => e.tier === tier);
  }

  stats(): { total: number; longTerm: number; daily: number } {
    this.ensureLoaded();
    let longTerm = 0;
    let daily = 0;
    for (const e of this.entries) {
      if (e.tier === 'long-term') longTerm++;
      else daily++;
    }
    return { total: this.entries.length, longTerm, daily };
  }
}

function parseEntriesFromMarkdown(
  raw: string,
  tier: 'daily' | 'long-term',
  fallbackSource: string,
): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('- ')) continue;

    const metaMatch = trimmed.match(/<!--\s*doom:(\{.*\})\s*-->\s*$/);
    if (metaMatch) {
      const content = trimmed.slice(2, metaMatch.index).trim();
      try {
        const meta = JSON.parse(metaMatch[1]!) as {
          id?: string;
          ts?: string;
          src?: string;
          sid?: string;
          tags?: string[];
        };
        entries.push({
          id: meta.id ?? `mem_${crypto.randomBytes(4).toString('hex')}`,
          tier,
          content,
          timestamp: meta.ts ?? new Date(0).toISOString(),
          source: meta.src ?? fallbackSource,
          sessionId: meta.sid,
          tags: Array.isArray(meta.tags) ? meta.tags : [],
        });
        continue;
      } catch {
        // Fall through to plain bullet parsing
      }
    }

    const content = trimmed.slice(2).trim();
    if (!content) continue;
    entries.push({
      id: `mem_${crypto.randomBytes(4).toString('hex')}`,
      tier,
      content,
      timestamp: new Date(0).toISOString(),
      source: fallbackSource,
      tags: [],
    });
  }

  return entries;
}
