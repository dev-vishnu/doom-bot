import type { EventBus } from '../core/event-bus.js';
import type { ScheduledJob } from '../core/types.js';
import type { IdentityLoader } from '../workspace/identity.js';

interface RegisteredJob {
  job: ScheduledJob;
  plugin?: string;
  lastRunMs: number;
}

/**
 * Lightweight proactive Heartbeat scheduler.
 * Runs plugin-registered interval jobs and parses active standing intents from
 * `HEARTBEAT.md` (lines starting with `- `, ignoring HTML comments).
 */
export class HeartbeatScheduler {
  private readonly identity: IdentityLoader;
  private readonly eventBus: EventBus;
  private readonly runPrompt: (prompt: string, sessionId: string) => Promise<void>;
  private readonly jobs = new Map<string, RegisteredJob>();
  private timer: NodeJS.Timeout | null = null;
  private lastHeartbeatMs = 0;

  constructor(options: {
    identity: IdentityLoader;
    eventBus: EventBus;
    runPrompt: (prompt: string, sessionId: string) => Promise<void>;
  }) {
    this.identity = options.identity;
    this.eventBus = options.eventBus;
    this.runPrompt = options.runPrompt;
  }

  register(job: ScheduledJob, plugin?: string): void {
    this.jobs.set(job.name, { job, plugin, lastRunMs: 0 });
  }

  unregisterByPlugin(pluginName: string): void {
    for (const [name, rec] of this.jobs.entries()) {
      if (rec.plugin === pluginName) {
        this.jobs.delete(name);
      }
    }
  }

  listJobs(): Array<{ name: string; intervalMs: number; plugin?: string; lastRunMs: number }> {
    return [...this.jobs.values()].map((r) => ({
      name: r.job.name,
      intervalMs: r.job.intervalMs,
      plugin: r.plugin,
      lastRunMs: r.lastRunMs,
    }));
  }

  start(tickIntervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(tickIntervalMs);
    }, Math.max(250, tickIntervalMs));
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick(heartbeatIntervalMs = 60_000): Promise<number> {
    const now = Date.now();
    let triggered = 0;

    for (const rec of this.jobs.values()) {
      if (now - rec.lastRunMs < rec.job.intervalMs) continue;
      rec.lastRunMs = now;
      triggered++;
      const started = performance.now();
      try {
        if (rec.job.run) {
          await rec.job.run();
        } else if (rec.job.prompt) {
          await this.runPrompt(rec.job.prompt, `heartbeat:${rec.job.name}`);
        }
        this.eventBus.emit('heartbeat.job', {
          name: rec.job.name,
          ok: true,
          durationMs: Math.round(performance.now() - started),
        });
      } catch (err) {
        this.eventBus.emit('heartbeat.job', {
          name: rec.job.name,
          ok: false,
          durationMs: Math.round(performance.now() - started),
          error: (err as Error).message,
        });
      }
    }

    if (now - this.lastHeartbeatMs >= heartbeatIntervalMs) {
      const intents = parseHeartbeatIntents(this.identity.readFile('HEARTBEAT.md'));
      if (intents.length > 0) {
        this.lastHeartbeatMs = now;
        for (let i = 0; i < intents.length; i++) {
          triggered++;
          const started = performance.now();
          try {
            await this.runPrompt(intents[i]!, 'heartbeat:main');
            this.eventBus.emit('heartbeat.job', {
              name: `intent-${i + 1}`,
              ok: true,
              durationMs: Math.round(performance.now() - started),
            });
          } catch (err) {
            this.eventBus.emit('heartbeat.job', {
              name: `intent-${i + 1}`,
              ok: false,
              durationMs: Math.round(performance.now() - started),
              error: (err as Error).message,
            });
          }
        }
      }
    }

    this.eventBus.emit('heartbeat.tick', {
      timestamp: new Date(now).toISOString(),
      jobsTriggered: triggered,
    });
    return triggered;
  }
}

export function parseHeartbeatIntents(markdown: string): string[] {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, '');
  return withoutComments
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
}
