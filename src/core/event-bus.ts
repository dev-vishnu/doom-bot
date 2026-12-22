import type { DoomEventMap, TraceEvent } from './types.js';

export type EventListener<T> = (event: TraceEvent<any>) => void;

/**
 * Low-overhead synchronous pub/sub event bus with a fixed-size ring buffer
 * so the Gateway Control UI can instantly inspect recent harness traces.
 */
export class EventBus {
  private readonly listeners = new Map<string, Set<EventListener<unknown>>>();
  private readonly wildcardListeners = new Set<EventListener<unknown>>();
  private readonly buffer: TraceEvent[];
  private readonly maxBufferSize: number;
  private nextId = 1;
  private writeIndex = 0;
  private count = 0;

  constructor(maxBufferSize = 500) {
    this.maxBufferSize = Math.max(10, maxBufferSize);
    this.buffer = new Array<TraceEvent>(this.maxBufferSize);
  }

  emit<K extends keyof DoomEventMap>(type: K, payload: DoomEventMap[K]): TraceEvent<K> {
    const event: TraceEvent<K> = {
      id: this.nextId++,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };

    this.buffer[this.writeIndex] = event;
    this.writeIndex = (this.writeIndex + 1) % this.maxBufferSize;
    if (this.count < this.maxBufferSize) {
      this.count++;
    }

    const specific = this.listeners.get(type);
    if (specific) {
      for (const listener of specific) {
        try {
          listener(event);
        } catch {
          // Observability listeners must never break the agent loop.
        }
      }
    }

    for (const listener of this.wildcardListeners) {
      try {
        listener(event);
      } catch {
        // Observability listeners must never break the agent loop.
      }
    }

    return event;
  }

  on<K extends keyof DoomEventMap>(type: K, listener: (event: TraceEvent<K>) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const wrapped = listener as EventListener<unknown>;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  onAny(listener: (event: TraceEvent) => void): () => void {
    const wrapped = listener as EventListener<unknown>;
    this.wildcardListeners.add(wrapped);
    return () => {
      this.wildcardListeners.delete(wrapped);
    };
  }

  recent(limit = 100): TraceEvent[] {
    const n = Math.min(limit, this.count);
    const results: TraceEvent[] = [];
    const start = (this.writeIndex - n + this.maxBufferSize) % this.maxBufferSize;
    for (let i = 0; i < n; i++) {
      const ev = this.buffer[(start + i) % this.maxBufferSize];
      if (ev) results.push(ev);
    }
    return results;
  }

  clear(): void {
    this.writeIndex = 0;
    this.count = 0;
  }
}
