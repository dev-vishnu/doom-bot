import fs from 'node:fs';
import path from 'node:path';
import type { ModelMessage } from 'ai';
import type { EventBus } from '../core/event-bus.js';

export interface SessionSummary {
  sessionId: string;
  messageCount: number;
  updatedAt: string;
}

/**
 * Fast in-memory session cache backed by append-only JSONL files in
 * `workspace/sessions/<sessionId>.jsonl`. Supports safe compaction with an
 * optional pre-compaction memory flush hook.
 */
export class SessionStore {
  private readonly sessionsDir: string;
  private readonly maxMessages: number;
  private readonly eventBus?: EventBus;
  private readonly cache = new Map<string, ModelMessage[]>();
  private readonly updatedAt = new Map<string, string>();

  constructor(workspaceDir: string, maxMessages = 60, eventBus?: EventBus) {
    this.sessionsDir = path.join(path.resolve(workspaceDir), 'sessions');
    this.maxMessages = Math.max(4, maxMessages);
    this.eventBus = eventBus;
  }

  getMessages(sessionId: string): ModelMessage[] {
    const cached = this.cache.get(sessionId);
    if (cached) return [...cached];

    const filePath = this.sessionFile(sessionId);
    if (!fs.existsSync(filePath)) {
      this.cache.set(sessionId, []);
      return [];
    }

    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    const messages: ModelMessage[] = [];
    for (const line of lines) {
      try {
        const msg = JSON.parse(line) as ModelMessage;
        // AI SDK v7 rejects system messages inside message history.
        if (msg.role === 'system') continue;
        messages.push(msg);
      } catch {
        // Ignore partially written trailing line.
      }
    }
    this.cache.set(sessionId, messages);
    this.updatedAt.set(sessionId, fs.statSync(filePath).mtime.toISOString());
    return [...messages];
  }

  append(sessionId: string, messages: ModelMessage[]): void {
    const filtered = messages.filter((m) => m.role !== 'system');
    if (filtered.length === 0) return;

    const current = this.getMessages(sessionId);
    current.push(...filtered);
    this.cache.set(sessionId, current);
    this.updatedAt.set(sessionId, new Date().toISOString());

    const filePath = this.sessionFile(sessionId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const payload = filtered.map((m) => JSON.stringify(m)).join('\n') + '\n';
    fs.appendFileSync(filePath, payload, 'utf8');
  }

  compactIfNeeded(
    sessionId: string,
    onEvict?: (evicted: ModelMessage[]) => void,
  ): boolean {
    const current = this.getMessages(sessionId);
    if (current.length <= this.maxMessages) return false;

    const keepCount = Math.max(4, Math.floor(this.maxMessages * 0.7));
    let splitIdx = current.length - keepCount;
    // Always start the kept window on a user message so tool call/result pairs stay intact.
    while (splitIdx > 0 && current[splitIdx]?.role !== 'user') {
      splitIdx--;
    }
    if (splitIdx <= 0) return false;

    const evicted = current.slice(0, splitIdx);
    const kept = current.slice(splitIdx);
    onEvict?.(evicted);

    this.cache.set(sessionId, kept);
    this.updatedAt.set(sessionId, new Date().toISOString());
    const filePath = this.sessionFile(sessionId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, kept.map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8');

    this.eventBus?.emit('session.compacted', {
      sessionId,
      before: current.length,
      after: kept.length,
    });
    return true;
  }

  clear(sessionId: string): void {
    this.cache.delete(sessionId);
    this.updatedAt.delete(sessionId);
    const filePath = this.sessionFile(sessionId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  listSessions(): SessionSummary[] {
    const ids = new Set<string>(this.cache.keys());
    if (fs.existsSync(this.sessionsDir)) {
      for (const file of fs.readdirSync(this.sessionsDir)) {
        if (file.endsWith('.jsonl')) {
          ids.add(decodeURIComponent(file.slice(0, -6)));
        }
      }
    }
    return [...ids]
      .sort()
      .map((sessionId) => ({
        sessionId,
        messageCount: this.getMessages(sessionId).length,
        updatedAt: this.updatedAt.get(sessionId) ?? new Date(0).toISOString(),
      }));
  }

  private sessionFile(sessionId: string): string {
    const safeName = encodeURIComponent(sessionId.trim() || 'main');
    return path.join(this.sessionsDir, `${safeName}.jsonl`);
  }
}
