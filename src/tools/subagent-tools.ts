import { z } from 'zod';
import type { CapabilityScope, DoomBotTool, RiskTier } from '../core/types.js';
import type { SubAgentManager } from '../runtime/subagent-manager.js';

const ScopeSchema = z.enum(['read', 'write', 'exec', 'network', 'external', 'memory']);
const RiskSchema = z.enum(['low', 'medium', 'high', 'critical']);

export function createSubAgentTools(manager: SubAgentManager): DoomBotTool<any, any>[] {
  const spawnSync: DoomBotTool<any, any> = {
    name: 'subagent_spawn',
    description:
      'Spawn an isolated specialist sub-agent to complete a focused subtask and return its result. Child policy can only narrow, never escalate.',
    scope: 'external',
    risk: 'medium',
    inputSchema: z.object({
      role: z.string().min(1).describe('Short role title, e.g. "Code Reviewer" or "Researcher"'),
      task: z.string().min(1).describe('Clear, self-contained task prompt for the sub-agent'),
      instructions: z.string().optional().describe('Optional role-specific instructions'),
      allowedScopes: z.array(ScopeSchema).optional(),
      maxRiskWithoutApproval: RiskSchema.optional(),
      maxSteps: z.number().int().min(1).max(20).optional(),
      timeoutMs: z.number().int().min(100).max(300_000).optional(),
    }),
    execute: async (input, ctx) => {
      const parentDepth = typeof ctx.metadata?.depth === 'number' ? ctx.metadata.depth : 0;
      const result = await manager.spawn({
        role: input.role,
        task: input.task,
        instructions: input.instructions,
        parentSessionId: ctx.sessionId,
        parentDepth,
        allowedScopes: input.allowedScopes as CapabilityScope[] | undefined,
        maxRiskWithoutApproval: input.maxRiskWithoutApproval as RiskTier | undefined,
        maxSteps: input.maxSteps,
        timeoutMs: input.timeoutMs,
      });
      return result;
    },
  };

  const fanout: DoomBotTool<any, any> = {
    name: 'subagent_fanout',
    description:
      'Spawn multiple specialist sub-agents in parallel to divide-and-conquer independent subtasks and return all aggregated results.',
    scope: 'external',
    risk: 'medium',
    inputSchema: z.object({
      workers: z
        .array(
          z.object({
            role: z.string().min(1),
            task: z.string().min(1),
            instructions: z.string().optional(),
            allowedScopes: z.array(ScopeSchema).optional(),
          }),
        )
        .min(1)
        .max(8),
    }),
    execute: async ({ workers }, ctx) => {
      const parentDepth = typeof ctx.metadata?.depth === 'number' ? ctx.metadata.depth : 0;
      const results = await manager.spawnParallel(
        workers.map((w: any) => ({
          role: w.role,
          task: w.task,
          instructions: w.instructions,
          parentSessionId: ctx.sessionId,
          parentDepth,
          allowedScopes: w.allowedScopes as CapabilityScope[] | undefined,
        })),
      );
      return {
        ok: results.every((r) => r.status === 'done'),
        count: results.length,
        results,
      };
    },
  };

  const spawnBackground: DoomBotTool<any, any> = {
    name: 'subagent_background',
    description: 'Spawn a sub-agent asynchronously in the background and immediately return its ID.',
    scope: 'external',
    risk: 'medium',
    inputSchema: z.object({
      role: z.string().min(1),
      task: z.string().min(1),
      instructions: z.string().optional(),
      allowedScopes: z.array(ScopeSchema).optional(),
    }),
    execute: (input, ctx) => {
      const parentDepth = typeof ctx.metadata?.depth === 'number' ? ctx.metadata.depth : 0;
      return manager.spawnBackground({
        role: input.role,
        task: input.task,
        instructions: input.instructions,
        parentSessionId: ctx.sessionId,
        parentDepth,
        allowedScopes: input.allowedScopes as CapabilityScope[] | undefined,
      });
    },
  };

  const statusTool: DoomBotTool<any, any> = {
    name: 'subagent_status',
    description: 'Check the status and result of a spawned sub-agent by ID.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({ id: z.string().min(1) }),
    execute: ({ id }) => {
      const rec = manager.status(id);
      return rec ? { ok: true, subagent: rec } : { ok: false, error: `Unknown sub-agent "${id}"` };
    },
  };

  const listTool: DoomBotTool<any, any> = {
    name: 'subagent_list',
    description: 'List active and recent sub-agents spawned in this harness.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({
      status: z.enum(['running', 'done', 'error', 'killed']).optional(),
    }),
    execute: ({ status }) => ({ ok: true, subagents: manager.list({ status }), limits: manager.getLimits() }),
  };

  const killTool: DoomBotTool<any, any> = {
    name: 'subagent_kill',
    description: 'Abort/kill a running background sub-agent by ID.',
    scope: 'external',
    risk: 'medium',
    inputSchema: z.object({ id: z.string().min(1) }),
    execute: ({ id }) => ({ ok: manager.kill(id), id }),
  };

  return [spawnSync, fanout, spawnBackground, statusTool, listTool, killTool];
}
