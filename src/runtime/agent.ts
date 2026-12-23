import { isStepCount, streamText, type LanguageModel, type ModelMessage } from 'ai';
import type { EventBus } from '../core/event-bus.js';
import type { DoomBotConfig, OutboundMessage, TokenUsage } from '../core/types.js';
import type { HookRegistry } from '../sdk/hooks.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { MemoryEngine } from '../workspace/memory.js';
import { hashPrefix, type ContextAssembler } from './context-assembler.js';
import { buildCompactionSummary, pruneMessagesForModel, type SessionStore } from './session-store.js';
import { TurnQueue } from './turn-queue.js';

export interface RunOptions {
  sessionId?: string;
  prompt: string;
  source?: 'agent' | 'heartbeat' | 'plugin' | 'cli';
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  metadata?: Record<string, unknown>;
}

/**
 * Stateful Doom Bot Agent Runtime built on Vercel AI SDK v7 (`streamText`).
 * Uses a cache-prefix-stable layout (`instructions` + deterministic eager tool
 * list with native `deferLoading` + `toolSearch`), tool-result pruning,
 * `stopWhen: isStepCount(maxSteps)`, `maxOutputTokens`, and persists clean
 * `responseMessages` across multi-step tool calls.
 */
export class DoomAgent {
  private readonly config: DoomBotConfig;
  private readonly model: LanguageModel;
  private readonly sessions: SessionStore;
  private readonly assembler: ContextAssembler;
  private readonly tools: ToolRegistry;
  private readonly memory: MemoryEngine;
  private readonly eventBus: EventBus;
  private readonly hooks?: HookRegistry;
  private readonly queue = new TurnQueue();

  constructor(options: {
    config: DoomBotConfig;
    model: LanguageModel;
    sessions: SessionStore;
    assembler: ContextAssembler;
    tools: ToolRegistry;
    memory: MemoryEngine;
    eventBus: EventBus;
    hooks?: HookRegistry;
  }) {
    this.config = options.config;
    this.model = options.model;
    this.sessions = options.sessions;
    this.assembler = options.assembler;
    this.tools = options.tools;
    this.memory = options.memory;
    this.eventBus = options.eventBus;
    this.hooks = options.hooks;
  }

  run(options: RunOptions): Promise<OutboundMessage> {
    const sessionId = options.sessionId?.trim() || 'main';
    return this.queue.enqueue(sessionId, () => this.executeTurn(sessionId, options));
  }

  private async executeTurn(sessionId: string, options: RunOptions): Promise<OutboundMessage> {
    const startedAt = performance.now();
    const source = options.source ?? 'agent';
    let effectivePrompt = options.prompt;

    if (this.hooks) {
      const check = await this.hooks.runBeforeTurn({ sessionId, prompt: effectivePrompt, source });
      if (check.blocked) {
        throw new Error(`Turn blocked by hook: ${check.blocked}`);
      }
      effectivePrompt = check.prompt;
    }

    this.eventBus.emit('turn.start', { sessionId, prompt: effectivePrompt, source });

    try {
      const ctx = this.assembler.assemble(effectivePrompt);
      const history = this.sessions.getMessages(sessionId);
      // Persist the clean user prompt, but send volatile skills/memories only
      // on the in-flight turn so the [tools + instructions + history] prefix
      // stays byte-identical across turns for provider KV/prompt caching.
      const userMessage: ModelMessage = { role: 'user', content: effectivePrompt };
      const inFlightUserMessage: ModelMessage = ctx.dynamicContext
        ? {
            role: 'user',
            content: `${effectivePrompt}\n\n<turn_context>\n${ctx.dynamicContext}\n</turn_context>`,
          }
        : userMessage;
      const messages = pruneMessagesForModel([...history, inFlightUserMessage]);

      const aiTools = this.tools.toAiSdkTools(
        {
          sessionId,
          workspaceDir: this.config.workspaceDir,
          signal: options.signal,
          metadata: options.metadata,
          callSource: source,
        },
        {
          pruneDenied: true,
          deferTools: true,
          promoteByPrompt: false,
        },
      );

      let toolsEager = 0;
      let toolsDeferred = 0;
      const eagerNames: string[] = [];
      for (const [name, t] of Object.entries(aiTools)) {
        if ((t as { deferLoading?: boolean }).deferLoading) {
          toolsDeferred++;
        } else {
          toolsEager++;
          eagerNames.push(name);
        }
      }
      const prefixHash = hashPrefix(`${eagerNames.join(',')}\n---\n${ctx.instructions}`);

      this.eventBus.emit('context.built', {
        sessionId,
        chars: ctx.chars,
        skills: ctx.matchedSkills,
        memories: ctx.memoryCount,
        toolsEager,
        toolsDeferred,
        prefixHash,
      });

      const result = streamText({
        model: this.model,
        instructions: ctx.instructions,
        messages,
        tools: aiTools,
        stopWhen: isStepCount(this.config.maxSteps),
        maxOutputTokens: this.config.model.maxOutputTokens,
        temperature: this.config.model.temperature,
        abortSignal: options.signal,
      });

      let fullText = '';
      let streamError: unknown;
      for await (const part of result.fullStream) {
        if (part.type === 'text-delta') {
          fullText += part.text;
          options.onDelta?.(part.text);
          this.eventBus.emit('turn.delta', { sessionId, delta: part.text });
        } else if (part.type === 'error') {
          streamError = part.error;
        }
      }

      if (streamError) {
        throw new Error(formatProviderError(streamError));
      }

      const [responseMessages, steps, finishReason, rawUsage] = await Promise.all([
        result.responseMessages,
        result.steps,
        result.finishReason,
        result.totalUsage,
      ]);

      this.sessions.append(sessionId, [userMessage, ...(responseMessages as ModelMessage[])]);
      this.sessions.compactIfNeeded(sessionId, (evicted) => {
        const snippet = buildCompactionSummary(evicted);
        if (snippet) {
          this.memory.remember({
            content: `Pre-compaction summary (${sessionId}): ${snippet}`,
            tier: 'daily',
            source: 'compaction-flush',
            sessionId,
            tags: ['compaction'],
          });
          this.eventBus.emit('memory.flush', { sessionId, savedCount: 1 });
        }
      });

      const usage: TokenUsage | undefined = rawUsage
        ? {
            inputTokens: rawUsage.inputTokens ?? 0,
            outputTokens: rawUsage.outputTokens ?? 0,
            totalTokens: rawUsage.totalTokens ?? (rawUsage.inputTokens ?? 0) + (rawUsage.outputTokens ?? 0),
          }
        : undefined;

      const durationMs = Math.round(performance.now() - startedAt);
      const output: OutboundMessage = {
        sessionId,
        text: fullText,
        steps: steps.length,
        durationMs,
        finishReason: String(finishReason),
        usage,
      };

      if (this.hooks) {
        await this.hooks.runAfterTurn({
          sessionId,
          text: fullText,
          steps: steps.length,
          durationMs,
        });
      }

      this.eventBus.emit('turn.end', output);
      return output;
    } catch (err) {
      const error = formatProviderError(err);
      this.eventBus.emit('turn.error', { sessionId, error });
      throw new Error(error);
    }
  }
}

export function formatProviderError(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err);
  const rec = err as {
    message?: string;
    statusCode?: number;
    responseBody?: string;
    cause?: unknown;
  };
  let detail = rec.message ?? String(err);
  if (typeof rec.responseBody === 'string' && rec.responseBody.trim()) {
    try {
      const parsed = JSON.parse(rec.responseBody) as { error?: { message?: string } };
      if (parsed.error?.message) {
        detail = parsed.error.message;
      } else {
        detail = rec.responseBody.slice(0, 300);
      }
    } catch {
      detail = rec.responseBody.slice(0, 300);
    }
  }
  if (typeof rec.statusCode === 'number') {
    return `[HTTP ${rec.statusCode}] ${detail}`;
  }
  return detail;
}
