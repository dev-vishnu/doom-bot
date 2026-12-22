import { z } from 'zod';
import type { DoomBotTool } from '../core/types.js';
import type { AutonomousRunner } from '../runtime/autonomous-loop.js';
import type { TaskStore } from '../runtime/task-store.js';

export function createTaskAndGoalTools(
  tasks: TaskStore,
  goals: AutonomousRunner,
): DoomBotTool<any, any>[] {
  const createTask: DoomBotTool<any, any> = {
    name: 'task_create',
    description: 'Create a persistent task (with optional dependency task IDs) in the workspace task DAG.',
    scope: 'write',
    risk: 'low',
    inputSchema: z.object({
      title: z.string().min(1),
      description: z.string().optional(),
      dependsOn: z.array(z.string()).default([]),
      owner: z.string().optional(),
    }),
    execute: (input) => ({ ok: true, task: tasks.create(input) }),
  };

  const updateTask: DoomBotTool<any, any> = {
    name: 'task_update',
    description: 'Update status, result, or verification note of a task.',
    scope: 'write',
    risk: 'low',
    inputSchema: z.object({
      id: z.string().min(1),
      status: z.enum(['pending', 'in_progress', 'blocked', 'done', 'failed']).optional(),
      result: z.string().optional(),
      verificationNote: z.string().optional(),
    }),
    execute: ({ id, ...patch }) => {
      const updated = tasks.update(id, patch);
      return updated ? { ok: true, task: updated } : { ok: false, error: `Task not found: ${id}` };
    },
  };

  const listTasks: DoomBotTool<any, any> = {
    name: 'task_list',
    description: 'List tasks in the workspace task DAG, optionally filtered by status or goalId.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({
      goalId: z.string().optional(),
      status: z.enum(['pending', 'in_progress', 'blocked', 'done', 'failed']).optional(),
    }),
    execute: (filter) => ({ ok: true, tasks: tasks.list(filter) }),
  };

  const runGoal: DoomBotTool<any, any> = {
    name: 'goal_run',
    description:
      'Execute an autonomous multi-step goal end-to-end: schedules unblocked tasks in parallel via sub-agents, verifies outputs, retries on failure, and saves summary to MEMORY.md.',
    scope: 'external',
    risk: 'medium',
    inputSchema: z.object({
      objective: z.string().min(1),
      maxRetries: z.number().int().min(0).max(5).optional(),
      maxParallel: z.number().int().min(1).max(8).optional(),
      steps: z
        .array(
          z.object({
            key: z.string().optional(),
            title: z.string().min(1),
            description: z.string().min(1),
            role: z.string().optional(),
            dependsOn: z.array(z.string()).optional(),
          }),
        )
        .optional(),
    }),
    execute: (input, ctx) =>
      goals.runGoal({
        ...input,
        sessionId: ctx.sessionId,
      }),
  };

  return [createTask, updateTask, listTasks, runGoal];
}
