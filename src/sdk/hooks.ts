import type { EventBus } from '../core/event-bus.js';

export interface BeforeTurnContext {
  sessionId: string;
  prompt: string;
  source: string;
}

export interface BeforeTurnResult {
  prompt?: string;
  block?: boolean;
  reason?: string;
}

export interface AfterTurnContext {
  sessionId: string;
  text: string;
  steps: number;
  durationMs: number;
}

export interface BeforeToolContext {
  sessionId: string;
  tool: string;
  input: unknown;
}

export interface BeforeToolResult {
  input?: unknown;
  block?: boolean;
  reason?: string;
}

export type BeforeTurnHook = (ctx: BeforeTurnContext) => Promise<BeforeTurnResult | void> | BeforeTurnResult | void;
export type AfterTurnHook = (ctx: AfterTurnContext) => Promise<void> | void;
export type BeforeToolHook = (ctx: BeforeToolContext) => Promise<BeforeToolResult | void> | BeforeToolResult | void;

/**
 * Interceptable lifecycle hook middleware (Claude Code / OpenClaw style).
 * Allows plugins & host apps to redact secrets, enforce custom guardrails,
 * rewrite prompts, or audit turns and tool calls.
 */
export class HookRegistry {
  private readonly beforeTurnHooks: BeforeTurnHook[] = [];
  private readonly afterTurnHooks: AfterTurnHook[] = [];
  private readonly beforeToolHooks: BeforeToolHook[] = [];
  private readonly eventBus?: EventBus;

  constructor(eventBus?: EventBus) {
    this.eventBus = eventBus;
  }

  onBeforeTurn(hook: BeforeTurnHook): () => void {
    this.beforeTurnHooks.push(hook);
    return () => {
      const idx = this.beforeTurnHooks.indexOf(hook);
      if (idx >= 0) this.beforeTurnHooks.splice(idx, 1);
    };
  }

  onAfterTurn(hook: AfterTurnHook): () => void {
    this.afterTurnHooks.push(hook);
    return () => {
      const idx = this.afterTurnHooks.indexOf(hook);
      if (idx >= 0) this.afterTurnHooks.splice(idx, 1);
    };
  }

  onBeforeToolCall(hook: BeforeToolHook): () => void {
    this.beforeToolHooks.push(hook);
    return () => {
      const idx = this.beforeToolHooks.indexOf(hook);
      if (idx >= 0) this.beforeToolHooks.splice(idx, 1);
    };
  }

  async runBeforeTurn(ctx: BeforeTurnContext): Promise<{ prompt: string; blocked?: string }> {
    let prompt = ctx.prompt;
    for (const hook of this.beforeTurnHooks) {
      const res = await hook({ ...ctx, prompt });
      if (res?.block) {
        const reason = res.reason ?? 'Blocked by beforeTurn hook';
        this.eventBus?.emit('hook.blocked', { hook: 'beforeTurn', reason, target: ctx.sessionId });
        return { prompt, blocked: reason };
      }
      if (typeof res?.prompt === 'string') {
        prompt = res.prompt;
      }
    }
    return { prompt };
  }

  async runAfterTurn(ctx: AfterTurnContext): Promise<void> {
    for (const hook of this.afterTurnHooks) {
      await hook(ctx);
    }
  }

  async runBeforeToolCall(ctx: BeforeToolContext): Promise<{ input: unknown; blocked?: string }> {
    let input = ctx.input;
    for (const hook of this.beforeToolHooks) {
      const res = await hook({ ...ctx, input });
      if (res?.block) {
        const reason = res.reason ?? 'Blocked by beforeToolCall hook';
        this.eventBus?.emit('hook.blocked', { hook: 'beforeToolCall', reason, target: ctx.tool });
        return { input, blocked: reason };
      }
      if (res && 'input' in res && res.input !== undefined) {
        input = res.input;
      }
    }
    return { input };
  }
}
