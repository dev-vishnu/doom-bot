import { tool as aiTool, type ToolSet } from 'ai';
import type { z } from 'zod';
import type { EventBus } from '../core/event-bus.js';
import { PolicyDeniedError } from '../core/errors.js';
import type { DoomBotTool, ToolContext } from '../core/types.js';
import type { PolicyEngine } from '../policy/engine.js';

/**
 * Central Tool Registry.
 * Adapts DoomBotTools (and any plugin-registered app tools) into Vercel AI SDK
 * v7 `ToolSet` entries wrapped with PolicyEngine checks and trace events.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, DoomBotTool<any, any>>();
  private readonly policy: PolicyEngine;
  private readonly eventBus?: EventBus;

  constructor(policy: PolicyEngine, eventBus?: EventBus) {
    this.policy = policy;
    this.eventBus = eventBus;
  }

  register<TInput extends z.ZodType, TOutput>(def: DoomBotTool<TInput, TOutput>): void {
    this.tools.set(def.name, def);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  unregisterByPlugin(pluginName: string): void {
    for (const [name, def] of this.tools.entries()) {
      if (def.plugin === pluginName) {
        this.tools.delete(name);
      }
    }
  }

  get(name: string): DoomBotTool<any, any> | undefined {
    return this.tools.get(name);
  }

  list(): Array<{
    name: string;
    description: string;
    scope: string;
    risk: string;
    plugin?: string;
    policyAction: string;
  }> {
    return [...this.tools.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        scope: t.scope,
        risk: t.risk,
        plugin: t.plugin,
        policyAction: this.policy.evaluate(t).action,
      }));
  }

  async executeDirect(name: string, input: unknown, ctx: ToolContext): Promise<unknown> {
    const def = this.tools.get(name);
    if (!def) {
      throw new Error(`Unknown tool "${name}"`);
    }
    const parsedInput = def.inputSchema.parse(input);
    await this.policy.enforce(def, ctx.sessionId, parsedInput);
    return def.execute(parsedInput, ctx);
  }

  /**
   * Builds a Vercel AI SDK v7 ToolSet bound to the current turn context.
   * Policy denials are returned as structured error payloads so the model can
   * explain or pick an alternative instead of crashing the stream.
   */
  toAiSdkTools(ctx: ToolContext): ToolSet {
    const toolSet: ToolSet = {};

    for (const def of this.tools.values()) {
      toolSet[def.name] = aiTool({
        description: def.description,
        inputSchema: def.inputSchema,
        execute: async (input) => {
          const startedAt = performance.now();
          this.eventBus?.emit('tool.call', {
            sessionId: ctx.sessionId,
            tool: def.name,
            scope: def.scope,
            input,
          });

          try {
            await this.policy.enforce(def, ctx.sessionId, input);
            const result = await def.execute(input, ctx);
            this.eventBus?.emit('tool.result', {
              sessionId: ctx.sessionId,
              tool: def.name,
              durationMs: Math.round(performance.now() - startedAt),
              ok: true,
            });
            return result;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.eventBus?.emit('tool.result', {
              sessionId: ctx.sessionId,
              tool: def.name,
              durationMs: Math.round(performance.now() - startedAt),
              ok: false,
              error: message,
            });
            if (err instanceof PolicyDeniedError) {
              return { ok: false, denied: true, code: err.code, error: message };
            }
            return { ok: false, error: message };
          }
        },
      });
    }

    return toolSet;
  }
}
