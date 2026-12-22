import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceIdentity } from '../core/types.js';

interface CachedFile {
  mtimeMs: number;
  content: string;
}

/**
 * Hot-reloading mtime-cached loader for workspace Markdown identity files.
 * Reads stay in-memory when files are unchanged for near-zero latency per turn.
 */
export class IdentityLoader {
  private readonly workspaceDir: string;
  private readonly cache = new Map<string, CachedFile>();

  constructor(workspaceDir: string) {
    this.workspaceDir = path.resolve(workspaceDir);
  }

  load(): WorkspaceIdentity {
    return {
      soul: this.readCached('SOUL.md'),
      agents: this.readCached('AGENTS.md'),
      user: this.readCached('USER.md'),
      heartbeat: this.readCached('HEARTBEAT.md'),
      loadedAt: Date.now(),
    };
  }

  readFile(name: 'SOUL.md' | 'AGENTS.md' | 'USER.md' | 'HEARTBEAT.md' | 'MEMORY.md'): string {
    return this.readCached(name);
  }

  writeFile(name: 'SOUL.md' | 'AGENTS.md' | 'USER.md' | 'HEARTBEAT.md' | 'MEMORY.md', content: string): void {
    const fullPath = path.join(this.workspaceDir, name);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
    this.cache.delete(fullPath);
  }

  private readCached(relativePath: string): string {
    const fullPath = path.join(this.workspaceDir, relativePath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      this.cache.delete(fullPath);
      return '';
    }

    const cached = this.cache.get(fullPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.content;
    }

    const content = fs.readFileSync(fullPath, 'utf8').trim();
    this.cache.set(fullPath, { mtimeMs: stat.mtimeMs, content });
    return content;
  }
}
