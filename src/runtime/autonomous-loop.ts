import crypto from 'node:crypto';
import type { EventBus } from '../core/event-bus.js';
import type { MemoryEngine } from '../workspace/memory.js';
import type { SubAgentManager, SubAgentResult } from './subagent-manager.js';
import type { TaskItem, TaskStore } from './task-store.js';

export interface PlannedStep {
  key?: string;
  title: string;
  description: string;
  role?: string;
  dependsOn?: string[];
}

export interface GoalRunOptions {
  objective: string;
  sessionId?: string;
  /** Optional explicit task DAG; if omitted, the runner creates a focused default plan. */
  steps?: PlannedStep[];
  maxRetries?: number;
  maxParallel?: number;
  maxIterations?: number;
  timeoutMs?: number;
  /** Optional custom verifier deciding whether a task's output satisfies completion criteria. */
  verify?: (task: TaskItem, result: SubAgentResult) => Promise<{ passed: boolean; note: string }> | { passed: boolean; note: string };
}

export interface GoalRunResult {
  goalId: string;
  objective: string;
  status: 'done' | 'partial' | 'failed';
  completed: number;
  failed: number;
  total: number;
  durationMs: number;
  tasks: TaskItem[];
}

/**
 * Autonomous Goal Loop:
 *   Plan DAG -> Execute ready wave in parallel via SubAgentManager ->
 *   Verify each result -> Retry with feedback on failure -> Persist outcome to MEMORY.md.
 */
export class AutonomousRunner {
  private readonly tasks: TaskStore;
  private readonly subAgents: SubAgentManager;
  private readonly memory: MemoryEngine;
  private readonly eventBus: EventBus;

  constructor(options: {
    tasks: TaskStore;
    subAgents: SubAgentManager;
    memory: MemoryEngine;
    eventBus: EventBus;
  }) {
    this.tasks = options.tasks;
    this.subAgents = options.subAgents;
    this.memory = options.memory;
    this.eventBus = options.eventBus;
  }

  async runGoal(options: GoalRunOptions): Promise<GoalRunResult> {
    const startedAt = performance.now();
    const goalId = `goal_${crypto.randomBytes(3).toString('hex')}`;
    const sessionId = options.sessionId ?? goalId;
    const maxRetries = Math.max(0, options.maxRetries ?? 1);
    const maxParallel = Math.max(1, options.maxParallel ?? 4);
    const maxIterations = Math.max(1, options.maxIterations ?? 20);

    const plannedSteps: PlannedStep[] =
      options.steps && options.steps.length > 0
        ? options.steps
        : [
            {
              key: 'execute',
              title: 'Execute objective',
              description: options.objective,
              role: 'Autonomous Worker',
            },
          ];

    // Map optional step keys -> created task IDs for dependency wiring.
    const keyToId = new Map<string, string>();
    const createdTasks: TaskItem[] = [];

    for (const step of plannedSteps) {
      const resolvedDeps = (step.dependsOn ?? [])
        .map((d) => keyToId.get(d) ?? d)
        .filter(Boolean);
      const task = this.tasks.create({
        title: step.title,
        description: step.description,
        goalId,
        dependsOn: resolvedDeps,
        owner: step.role ?? 'Autonomous Worker',
      });
      if (step.key) keyToId.set(step.key, task.id);
      createdTasks.push(task);
    }

    this.eventBus.emit('goal.start', {
      goalId,
      objective: options.objective,
      taskCount: createdTasks.length,
    });

    const feedbackByTask = new Map<string, string>();
    const verifyFn =
      options.verify ??
      ((_task: TaskItem, res: SubAgentResult) => ({
        passed: res.status === 'done' && res.text.trim().length > 0,
        note: res.status === 'done' ? 'Non-empty verified output' : res.error ?? 'Execution did not succeed',
      }));

    let iterations = 0;
    while (iterations < maxIterations) {
      iterations++;
      const ready = this.tasks.readyTasks(goalId).slice(0, maxParallel);
      if (ready.length === 0) break;

      for (const task of ready) {
        this.tasks.update(task.id, { status: 'in_progress', attempts: task.attempts + 1 });
        this.eventBus.emit('goal.step', {
          goalId,
          taskId: task.id,
          title: task.title,
          status: 'in_progress',
          attempt: task.attempts + 1,
        });
      }

      const waveResults = await this.subAgents.spawnParallel(
        ready.map((task) => {
          const prevFeedback = feedbackByTask.get(task.id);
          const prompt = prevFeedback
            ? `Objective: ${options.objective}\nTask: ${task.description}\nPrevious attempt failed verification: ${prevFeedback}\nPlease fix the issue and try again.`
            : `Objective: ${options.objective}\nTask: ${task.description}`;
          return {
            role: task.owner ?? 'Autonomous Worker',
            task: prompt,
            parentSessionId: sessionId,
            timeoutMs: options.timeoutMs,
          };
        }),
      );

      for (let i = 0; i < ready.length; i++) {
        const task = ready[i]!;
        const result = waveResults[i]!;
        const currentAttempt = task.attempts + 1;

        const verification = await verifyFn(task, result);
        this.eventBus.emit('goal.verify', {
          goalId,
          taskId: task.id,
          passed: verification.passed,
          note: verification.note,
        });

        if (verification.passed) {
          this.tasks.update(task.id, {
            status: 'done',
            result: result.text.slice(0, 2000),
            verificationNote: verification.note,
          });
          this.eventBus.emit('goal.step', {
            goalId,
            taskId: task.id,
            title: task.title,
            status: 'done',
            attempt: currentAttempt,
          });
        } else if (currentAttempt <= maxRetries) {
          feedbackByTask.set(task.id, verification.note);
          this.tasks.update(task.id, {
            status: 'pending',
            verificationNote: `Retry scheduled: ${verification.note}`,
          });
        } else {
          this.tasks.update(task.id, {
            status: 'failed',
            result: result.text.slice(0, 2000),
            verificationNote: verification.note,
          });
          this.eventBus.emit('goal.step', {
            goalId,
            taskId: task.id,
            title: task.title,
            status: 'failed',
            attempt: currentAttempt,
          });
        }
      }
    }

    const finalTasks = this.tasks.list({ goalId });
    const completed = finalTasks.filter((t) => t.status === 'done').length;
    const failed = finalTasks.filter((t) => t.status === 'failed').length;
    const total = finalTasks.length;
    const status: GoalRunResult['status'] =
      completed === total ? 'done' : completed > 0 ? 'partial' : 'failed';
    const durationMs = Math.round(performance.now() - startedAt);

    this.memory.remember({
      content: `Goal "${options.objective}" finished (${status}): ${completed}/${total} tasks completed in ${durationMs}ms.`,
      tier: 'long-term',
      source: 'autonomous-runner',
      sessionId,
      tags: ['goal', status],
    });

    this.eventBus.emit('goal.end', {
      goalId,
      objective: options.objective,
      status,
      completed,
      total,
      durationMs,
    });

    return {
      goalId,
      objective: options.objective,
      status,
      completed,
      failed,
      total,
      durationMs,
      tasks: finalTasks,
    };
  }
}
