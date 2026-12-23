import crypto from 'node:crypto';
import type { LanguageModel } from 'ai';
import type { EventBus } from '../core/event-bus.js';
import { PolicyDeniedError } from '../core/errors.js';
import type {
  CapabilityScope,
  DoomBotConfig,
  OutboundMessage,
  PolicyConfig,
  RiskTier,
} from '../core/types.js';
import { PolicyEngine } from '../policy/engine.js';
import { ToolRegistry } from '../tools/registry.js';
import type { IdentityLoader } from '../workspace/identity.js';
import type { MemoryEngine } from '../workspace/memory.js';
import type { SkillRegistry } from '../workspace/skills.js';
import { DoomAgent } from './agent.js';
import { ContextAssembler } from './context-assembler.js';
import type { SessionStore } from './session-store.js';

const RISK_ORDER: Record<RiskTier, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export interface SubAgentSpec {
  role: string;
  task: string;
  instructions?: string;
  parentSessionId: string;
  parentDepth?: number;
  /** Narrowed scopes (can NEVER widen beyond parent allowedScopes). */
  allowedScopes?: CapabilityScope[];
  /** Narrowed risk ceiling (can NEVER exceed parent maxRiskWithoutApproval). */
  maxRiskWithoutApproval?: RiskTier;
  /** Optional explicit allowlist of tool names visible to this sub-agent. */
  allowTools?: string[];
  maxSteps?: number;
  timeoutMs?: number;
  /** Override model instance per specialist worker (e.g. fast model vs reasoning model). */
  model?: LanguageModel;
}

export interface SubAgentResult {
  id: string;
  role: string;
  sessionId: string;
  depth: number;
  status: 'done' | 'error' | 'killed';
  text: string;
  steps: number;
  durationMs: number;
  error?: string;
}

export interface SubAgentRecord {
  id: string;
  parentSessionId: string;
  sessionId: string;
  role: string;
  task: string;
  depth: number;
  mode: 'sync' | 'parallel' | 'background';
  status: 'running' | 'done' | 'error' | 'killed';
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  steps: number;
  text?: string;
  error?: string;
}

interface ActiveExecution {
  record: SubAgentRecord;
  controller: AbortController;
  promise: Promise<SubAgentResult>;
}

/**
 * Autonomous Sub-Agent Spawner & Orchestrator.
 *
 * Security invariants:
 * - Strict **depth guard** (`maxDepth`, default 3) prevents recursive fork bombs.
 * - Strict **concurrency cap** (`maxConcurrent`, default 8) protects memory & rate limits.
 * - Strict **policy narrowing**: child agents can only intersect/narrow parent scopes
 *   and risk ceilings — they can NEVER escalate privileges.
 * - Isolated per-child sessions (`sub:<parent>:<id>`) keep parent context lean.
 */
export class SubAgentManager {
  private readonly config: DoomBotConfig;
  private model: LanguageModel;
  private readonly identity: IdentityLoader;
  private readonly memory: MemoryEngine;
  private readonly skills: SkillRegistry;
  private readonly parentTools: ToolRegistry;
  private readonly sessions: SessionStore;
  private readonly eventBus: EventBus;
  private readonly maxDepth: number;
  private readonly maxConcurrent: number;
  private readonly records = new Map<string, SubAgentRecord>();
  private readonly active = new Map<string, ActiveExecution>();

  constructor(options: {
    config: DoomBotConfig;
    model: LanguageModel;
    identity: IdentityLoader;
    memory: MemoryEngine;
    skills: SkillRegistry;
    tools: ToolRegistry;
    sessions: SessionStore;
    eventBus: EventBus;
    maxDepth?: number;
    maxConcurrent?: number;
  }) {
    this.config = options.config;
    this.model = options.model;
    this.identity = options.identity;
    this.memory = options.memory;
    this.skills = options.skills;
    this.parentTools = options.tools;
    this.sessions = options.sessions;
    this.eventBus = options.eventBus;
    this.maxDepth = options.maxDepth ?? 3;
    this.maxConcurrent = options.maxConcurrent ?? 8;
  }

  setModel(model: LanguageModel): void {
    this.model = model;
  }

  /**
   * Computes a strictly narrowed PolicyConfig for a child sub-agent.
   * Any requested scope or risk tier wider than the parent's is silently clamped.
   */
  private narrowPolicy(spec: SubAgentSpec): PolicyConfig {
    const parent = this.config.policy;
    const allowedScopes = spec.allowedScopes
      ? parent.allowedScopes.filter((s) => spec.allowedScopes!.includes(s))
      : [...parent.allowedScopes];

    const maxRiskWithoutApproval: RiskTier =
      spec.maxRiskWithoutApproval &&
      RISK_ORDER[spec.maxRiskWithoutApproval] < RISK_ORDER[parent.maxRiskWithoutApproval]
        ? spec.maxRiskWithoutApproval
        : parent.maxRiskWithoutApproval;

    return {
      ...parent,
      allowedScopes,
      maxRiskWithoutApproval,
      // Never auto-enable shell exec for child unless parent explicitly enabled AND child requests exec
      allowShellExec: parent.allowShellExec && allowedScopes.includes('exec'),
      allowPathEscape: false,
      rules: [...parent.rules],
      deniedTools: [...parent.deniedTools],
    };
  }

  private buildChildTools(spec: SubAgentSpec, childPolicy: PolicyConfig, depth: number): ToolRegistry {
    const registry = new ToolRegistry(new PolicyEngine(childPolicy, this.eventBus), this.eventBus);
    const allowSet = spec.allowTools ? new Set(spec.allowTools) : null;

    for (const meta of this.parentTools.list()) {
      // Prevent runaway recursion: disallow background/spawn tools at max depth
      if (depth >= this.maxDepth && meta.name.startsWith('subagent_')) continue;
      if (allowSet && !allowSet.has(meta.name)) continue;

      const original = this.parentTools.get(meta.name);
      if (original) {
        registry.register(original);
      }
    }

    return registry;
  }

  private launch(spec: SubAgentSpec, mode: 'sync' | 'parallel' | 'background'): ActiveExecution {
    const depth = (spec.parentDepth ?? 0) + 1;
    if (depth > this.maxDepth) {
      throw new PolicyDeniedError(
        'subagent_spawn',
        `Max sub-agent depth (${this.maxDepth}) exceeded for role "${spec.role}"`,
      );
    }

    if (this.active.size >= this.maxConcurrent) {
      throw new PolicyDeniedError(
        'subagent_spawn',
        `Max concurrent sub-agents (${this.maxConcurrent}) reached`,
      );
    }

    const id = `sa_${crypto.randomBytes(4).toString('hex')}`;
    const sessionId = `sub:${spec.parentSessionId}:${id}`;
    const controller = new AbortController();

    const record: SubAgentRecord = {
      id,
      parentSessionId: spec.parentSessionId,
      sessionId,
      role: spec.role,
      task: spec.task,
      depth,
      mode,
      status: 'running',
      startedAt: new Date().toISOString(),
      steps: 0,
    };

    this.records.set(id, record);
    this.eventBus.emit('subagent.spawn', {
      id,
      parentSessionId: spec.parentSessionId,
      role: spec.role,
      depth,
      mode,
    });

    const childPolicyConfig = this.narrowPolicy(spec);
    const childPolicy = new PolicyEngine(childPolicyConfig, this.eventBus);
    const childTools = this.buildChildTools(spec, childPolicyConfig, depth);

    const rolePrefix = `## Assigned Sub-Agent Role: ${spec.role}\n${
      spec.instructions ??
      'Focus tightly on the assigned task. Return a concise, evidence-backed result for the parent orchestrator.'
    }`;

    const baseAssembler = new ContextAssembler({
      identity: this.identity,
      memory: this.memory,
      skills: this.skills,
      maxChars: Math.max(2000, this.config.maxContextChars - rolePrefix.length - 100),
    });

    const childAssembler: ContextAssembler = Object.create(baseAssembler);
    childAssembler.assemble = (prompt: string) => {
      const assembled = baseAssembler.assemble(prompt);
      const instructions = `${rolePrefix}\n\n---\n\n${assembled.instructions}`;
      return {
        ...assembled,
        instructions,
        chars: instructions.length,
      };
    };

    const childAgent = new DoomAgent({
      config: {
        ...this.config,
        maxSteps: Math.min(spec.maxSteps ?? this.config.maxSteps, this.config.maxSteps),
        policy: childPolicyConfig,
      },
      model: spec.model ?? this.model,
      sessions: this.sessions,
      assembler: childAssembler,
      tools: childTools,
      memory: this.memory,
      eventBus: this.eventBus,
    });

    // Optional per-subagent timeout guard
    let timeoutHandle: NodeJS.Timeout | undefined;
    if (spec.timeoutMs && spec.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        controller.abort(new Error(`Sub-agent "${spec.role}" timed out after ${spec.timeoutMs}ms`));
      }, spec.timeoutMs);
      timeoutHandle.unref?.();
    }

    const startedAt = performance.now();
    const promise: Promise<SubAgentResult> = childAgent
      .run({
        sessionId,
        prompt: spec.task,
        source: 'agent',
        signal: controller.signal,
        metadata: { subagentId: id, role: spec.role, parentSessionId: spec.parentSessionId, depth },
      })
      .then((res: OutboundMessage): SubAgentResult => {
        const durationMs = Math.round(performance.now() - startedAt);
        record.status = controller.signal.aborted ? 'killed' : 'done';
        record.finishedAt = new Date().toISOString();
        record.durationMs = durationMs;
        record.steps = res.steps;
        record.text = res.text;
        this.eventBus.emit('subagent.end', {
          id,
          parentSessionId: spec.parentSessionId,
          role: spec.role,
          status: record.status,
          durationMs,
          steps: res.steps,
        });
        return {
          id,
          role: spec.role,
          sessionId,
          depth,
          status: record.status,
          text: res.text,
          steps: res.steps,
          durationMs,
        };
      })
      .catch((err: unknown): SubAgentResult => {
        const durationMs = Math.round(performance.now() - startedAt);
        const errorMsg = err instanceof Error ? err.message : String(err);
        const status: 'killed' | 'error' = controller.signal.aborted ? 'killed' : 'error';
        record.status = status;
        record.finishedAt = new Date().toISOString();
        record.durationMs = durationMs;
        record.error = errorMsg;
        if (status === 'error') {
          this.eventBus.emit('subagent.error', { id, role: spec.role, error: errorMsg });
        }
        this.eventBus.emit('subagent.end', {
          id,
          parentSessionId: spec.parentSessionId,
          role: spec.role,
          status,
          durationMs,
          steps: 0,
        });
        return {
          id,
          role: spec.role,
          sessionId,
          depth,
          status,
          text: '',
          steps: 0,
          durationMs,
          error: errorMsg,
        };
      })
      .finally(() => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        this.active.delete(id);
      });

    // Keep childPolicy reference used strictly via PolicyEngine construction above
    void childPolicy;

    const execution: ActiveExecution = { record, controller, promise };
    this.active.set(id, execution);
    return execution;
  }

  async spawn(spec: SubAgentSpec): Promise<SubAgentResult> {
    return this.launch(spec, 'sync').promise;
  }

  async spawnParallel(specs: SubAgentSpec[]): Promise<SubAgentResult[]> {
    const executions = specs.map((spec) => this.launch(spec, 'parallel'));
    const settled = await Promise.allSettled(executions.map((e) => e.promise));
    return settled.map((s, idx) => {
      if (s.status === 'fulfilled') return s.value;
      const exec = executions[idx]!;
      return {
        id: exec.record.id,
        role: exec.record.role,
        sessionId: exec.record.sessionId,
        depth: exec.record.depth,
        status: 'error' as const,
        text: '',
        steps: 0,
        durationMs: 0,
        error: String(s.reason),
      };
    });
  }

  spawnBackground(spec: SubAgentSpec): SubAgentRecord {
    const exec = this.launch(spec, 'background');
    return { ...exec.record };
  }

  status(id: string): SubAgentRecord | undefined {
    const rec = this.records.get(id);
    return rec ? { ...rec } : undefined;
  }

  async waitFor(id: string): Promise<SubAgentResult | undefined> {
    const active = this.active.get(id);
    if (active) return active.promise;
    const rec = this.records.get(id);
    if (!rec) return undefined;
    return {
      id: rec.id,
      role: rec.role,
      sessionId: rec.sessionId,
      depth: rec.depth,
      status: rec.status === 'running' ? 'error' : rec.status,
      text: rec.text ?? '',
      steps: rec.steps,
      durationMs: rec.durationMs ?? 0,
      error: rec.error,
    };
  }

  list(filter?: { parentSessionId?: string; status?: SubAgentRecord['status'] }): SubAgentRecord[] {
    let items = [...this.records.values()];
    if (filter?.parentSessionId) {
      items = items.filter((r) => r.parentSessionId === filter.parentSessionId);
    }
    if (filter?.status) {
      items = items.filter((r) => r.status === filter.status);
    }
    return items.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map((r) => ({ ...r }));
  }

  kill(id: string): boolean {
    const exec = this.active.get(id);
    if (!exec) return false;
    exec.record.status = 'killed';
    exec.controller.abort(new Error(`Sub-agent "${id}" killed by orchestrator`));
    return true;
  }

  killAll(): number {
    let count = 0;
    for (const id of [...this.active.keys()]) {
      if (this.kill(id)) count++;
    }
    return count;
  }

  getLimits(): { maxDepth: number; maxConcurrent: number; active: number; total: number } {
    return {
      maxDepth: this.maxDepth,
      maxConcurrent: this.maxConcurrent,
      active: this.active.size,
      total: this.records.size,
    };
  }
}
