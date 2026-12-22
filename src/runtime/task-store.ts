import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EventBus } from '../core/event-bus.js';

export type TaskStatus = 'pending' | 'in_progress' | 'blocked' | 'done' | 'failed';

export interface TaskItem {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  goalId?: string;
  dependsOn: string[];
  owner?: string;
  attempts: number;
  result?: string;
  verificationNote?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Persistent DAG-aware Task Store backed by `workspace/tasks.json`.
 * Drives autonomous goal execution by tracking dependencies, retries,
 * verification notes, and parallel-ready waves.
 */
export class TaskStore {
  private readonly filePath: string;
  private readonly eventBus?: EventBus;
  private tasks: TaskItem[] = [];
  private loaded = false;

  constructor(workspaceDir: string, eventBus?: EventBus) {
    this.filePath = path.join(path.resolve(workspaceDir), 'tasks.json');
    this.eventBus = eventBus;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        this.tasks = Array.isArray(parsed) ? parsed : [];
      } catch {
        this.tasks = [];
      }
    }
    this.loaded = true;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.tasks, null, 2), 'utf8');
  }

  create(input: {
    title: string;
    description?: string;
    goalId?: string;
    dependsOn?: string[];
    owner?: string;
  }): TaskItem {
    this.ensureLoaded();
    const now = new Date().toISOString();
    const item: TaskItem = {
      id: `task_${crypto.randomBytes(3).toString('hex')}`,
      title: input.title.trim(),
      description: (input.description ?? input.title).trim(),
      status: 'pending',
      goalId: input.goalId,
      dependsOn: input.dependsOn ?? [],
      owner: input.owner,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.push(item);
    this.save();
    this.eventBus?.emit('task.updated', {
      id: item.id,
      title: item.title,
      status: item.status,
      owner: item.owner,
    });
    return { ...item };
  }

  get(id: string): TaskItem | undefined {
    this.ensureLoaded();
    const item = this.tasks.find((t) => t.id === id);
    return item ? { ...item } : undefined;
  }

  update(
    id: string,
    patch: Partial<Pick<TaskItem, 'status' | 'owner' | 'attempts' | 'result' | 'verificationNote' | 'title' | 'description'>>,
  ): TaskItem | undefined {
    this.ensureLoaded();
    const item = this.tasks.find((t) => t.id === id);
    if (!item) return undefined;
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    this.save();
    this.eventBus?.emit('task.updated', {
      id: item.id,
      title: item.title,
      status: item.status,
      owner: item.owner,
    });
    return { ...item };
  }

  list(filter?: { goalId?: string; status?: TaskStatus }): TaskItem[] {
    this.ensureLoaded();
    let result = this.tasks;
    if (filter?.goalId) result = result.filter((t) => t.goalId === filter.goalId);
    if (filter?.status) result = result.filter((t) => t.status === filter.status);
    return result.map((t) => ({ ...t }));
  }

  /**
   * Returns pending tasks whose dependencies are all `done`.
   */
  readyTasks(goalId?: string): TaskItem[] {
    this.ensureLoaded();
    const statusMap = new Map(this.tasks.map((t) => [t.id, t.status]));
    return this.tasks
      .filter((t) => {
        if (goalId && t.goalId !== goalId) return false;
        if (t.status !== 'pending') return false;
        return t.dependsOn.every((depId) => statusMap.get(depId) === 'done');
      })
      .map((t) => ({ ...t }));
  }

  clear(goalId?: string): number {
    this.ensureLoaded();
    const before = this.tasks.length;
    this.tasks = goalId ? this.tasks.filter((t) => t.goalId !== goalId) : [];
    this.save();
    return before - this.tasks.length;
  }
}
