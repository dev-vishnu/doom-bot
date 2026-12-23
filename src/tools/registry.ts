import { tool as aiTool, toolSearch, type ToolSet } from 'ai';
import type { z } from 'zod';
import type { EventBus } from '../core/event-bus.js';
import { PolicyDeniedError } from '../core/errors.js';
import type { DoomBotTool, ToolContext } from '../core/types.js';
import type { PolicyEngine } from '../policy/engine.js';

export interface ToAiSdkToolsOptions {
  /** Omit tools already denied by PolicyEngine (e.g. shell_exec when disabled). */
  pruneDenied?: boolean;
  /**
   * Defer non-core tool schemas behind AI SDK v7's native `toolSearch` so
   * simple turns don't pay ~3,000+ tokens of unused tool definitions.
   */
  deferTools?: boolean;
  /**
   * Keep eager tool list identical across turns to maximize provider KV/prompt
   * cache prefix hits. When false, keyword matches in `prompt` promote tools.
   * Defaults to `false` for maximum cache prefix stability.
   */
  promoteByPrompt?: boolean;
  /** User prompt used when `promoteByPrompt` is true. */
  prompt?: string;
}

const CORE_EAGER_TOOLS = new Set([
  'memory_recall',
  'memory_write',
  'fs_read',
  'fs_list',
]);

function shouldPromoteForPrompt(name: string, prompt: string): boolean {
  if (!prompt) return false;
  const p = prompt.toLowerCase();
  if (name === 'fs_write' && /\b(write|create|save|edit|update|patch|append|modify|file)\b/.test(p)) return true;
  if (name === 'fs_search' && /\b(search|find|grep|locate|scan)\b/.test(p)) return true;
  if (name.startsWith('subagent_') && /\b(sub[\s-]?agent|delegate|spawn|parallel|fanout|worker|researcher|reviewer)\b/.test(p)) return true;
  if ((name.startsWith('task_') || name === 'goal_run') && /\b(task|goal|plan|todo|objective|milestone|roadmap)\b/.test(p)) return true;
  if (name === 'shell_exec' && /\b(shell|bash|command|run|exec|terminal|npm|git)\b/.test(p)) return true;
  const tokens = name.toLowerCase().split('_').filter((t) => t.length >= 3);
  return tokens.some((t) => p.includes(t));
}

/**
 * Central Tool Registry.
 * Adapts DoomBotTools (and any plugin-registered app tools) into Vercel AI SDK
 * v7 `ToolSet` entries wrapped with PolicyEngine checks, deterministic ordering
 * (for KV/prompt cache prefix stability), native `deferLoading` + `toolSearch`,
 * and trace events.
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
   * Builds a deterministically sorted Vercel AI SDK v7 ToolSet bound to the
   * current turn context. Deterministic ordering + stable core eager tools
   * keeps the provider KV/prompt cache prefix byte-identical across turns.
   */
  toAiSdkTools(ctx: ToolContext, options: ToAiSdkToolsOptions = {}): ToolSet {
    const toolSet: ToolSet = {};
    const prompt = options.prompt ?? '';
    const promoteByPrompt = Boolean(options.promoteByPrompt);
    let deferredCount = 0;

    const sortedDefs = [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));

    for (const def of sortedDefs) {
      if (options.pruneDenied && this.policy.evaluate(def).action === 'deny') {
        continue;
      }

      const shouldDefer =
        Boolean(options.deferTools) &&
        !CORE_EAGER_TOOLS.has(def.name) &&
        !(promoteByPrompt && shouldPromoteForPrompt(def.name, prompt));

      if (shouldDefer) deferredCount++;

      toolSet[def.name] = aiTool({
        description: def.description,
        inputSchema: def.inputSchema,
        ...(shouldDefer ? { deferLoading: true } : {}),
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

    if (deferredCount > 0) {
      toolSet.tool_search = toolSearch({ maxResults: 5 });
    }

    return toolSet;
  }
}
