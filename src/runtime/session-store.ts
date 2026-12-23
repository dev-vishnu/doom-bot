import fs from 'node:fs';
import path from 'node:path';
import type { ModelMessage } from 'ai';
import type { EventBus } from '../core/event-bus.js';

export interface SessionSummary {
  sessionId: string;
  messageCount: number;
  updatedAt: string;
}

export function estimateMessagesChars(messages: ModelMessage[]): number {
  let total = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      total += m.content.length;
    } else if (Array.isArray(m.content)) {
      total += JSON.stringify(m.content).length;
    }
  }
  return total;
}

/**
 * Prunes bulky older tool result payloads before sending history to the LLM,
 * keeping recent turns completely intact while cutting prompt latency/tokens.
 */
export function pruneMessagesForModel(
  messages: ModelMessage[],
  options: { keepRecent?: number; maxToolResultChars?: number } = {},
): ModelMessage[] {
  const keepRecent = options.keepRecent ?? 4;
  const maxChars = options.maxToolResultChars ?? 350;
  const cutoff = Math.max(0, messages.length - keepRecent);
  if (cutoff === 0) return messages;

  return messages.map((msg, idx) => {
    if (idx >= cutoff || msg.role !== 'tool' || !Array.isArray(msg.content)) {
      return msg;
    }
    let changed = false;
    const nextParts = msg.content.map((part) => {
      if (!part || typeof part !== 'object' || part.type !== 'tool-result') return part;
      const raw = JSON.stringify((part as { output?: unknown }).output ?? '');
      if (raw.length <= maxChars) return part;
      changed = true;
      return {
        ...part,
        output: {
          type: 'text',
          value: `[pruned tool output: ${raw.length} chars] ${raw.slice(0, 120)}…`,
        },
      };
    });
    return changed ? ({ ...msg, content: nextParts } as ModelMessage) : msg;
  });
}

export function buildCompactionSummary(evicted: ModelMessage[], maxChars = 600): string {
  const lines: string[] = [];
  for (const m of evicted) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text =
      typeof m.content === 'string'
        ? m.content.trim()
        : Array.isArray(m.content)
          ? m.content
              .map((p) => (p && typeof p === 'object' && p.type === 'text' ? String((p as { text?: unknown }).text ?? '') : ''))
              .filter(Boolean)
              .join(' ')
              .trim()
          : '';
    if (!text) continue;
    lines.push(`${m.role === 'user' ? 'U' : 'A'}: ${text.replace(/\s+/g, ' ').slice(0, 110)}`);
  }
  const summary = lines.slice(-6).join(' | ');
  return summary.length > maxChars ? `${summary.slice(0, maxChars)}…` : summary;
}

/**
 * Fast in-memory session cache backed by append-only JSONL files in
 * `workspace/sessions/<sessionId>.jsonl`. Supports message-count AND
 * char/token-budget compaction with a pre-compaction memory flush hook.
 */
export class SessionStore {
  private readonly sessionsDir: string;
  private readonly maxMessages: number;
  private readonly maxChars: number;
  private readonly eventBus?: EventBus;
  private readonly cache = new Map<string, ModelMessage[]>();
  private readonly updatedAt = new Map<string, string>();

  constructor(workspaceDir: string, maxMessages = 60, eventBus?: EventBus, maxChars = 20_000) {
    this.sessionsDir = path.join(path.resolve(workspaceDir), 'sessions');
    this.maxMessages = Math.max(4, maxMessages);
    this.maxChars = Math.max(2000, maxChars);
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
    const totalChars = estimateMessagesChars(current);
    if (current.length <= this.maxMessages && totalChars <= this.maxChars) return false;

    const targetCount = Math.max(4, Math.floor(this.maxMessages * 0.65));
    let splitIdx = current.length - targetCount;
    if (splitIdx < 0) splitIdx = 0;

    // Also trim down to char budget if messages are unusually large
    while (splitIdx < current.length - 4 && estimateMessagesChars(current.slice(splitIdx)) > this.maxChars * 0.7) {
      splitIdx++;
    }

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
      charsBefore: totalChars,
      charsAfter: estimateMessagesChars(kept),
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
