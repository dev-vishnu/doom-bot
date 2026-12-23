import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveWorkspacePath } from '../core/path-guard.js';
import type { DoomBotTool } from '../core/types.js';
import type { MemoryEngine } from '../workspace/memory.js';

const execFileAsync = promisify(execFile);

export interface BuiltinToolsOptions {
  memory: MemoryEngine;
  allowPathEscape?: boolean;
}

/**
 * Default OpenClaw workspace tools.
 * Note: `shell_exec` is registered with scope `exec` & risk `high`, so it is
 * DENIED by default until a host explicitly enables `policy.allowShellExec`.
 */
export function createBuiltinTools(options: BuiltinToolsOptions): DoomBotTool<any, any>[] {
  const allowEscape = options.allowPathEscape ?? false;

  const fsList: DoomBotTool<any, any> = {
    name: 'fs_list',
    description: 'List files and directories relative to the agent workspace root.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({
      dir: z.string().default('.').describe('Relative directory path inside the workspace'),
    }),
    execute: ({ dir }, ctx) => {
      const target = resolveWorkspacePath(ctx.workspaceDir, dir, allowEscape);
      if (!fs.existsSync(target)) {
        return { ok: false, error: `Directory not found: ${dir}` };
      }
      const entries = fs.readdirSync(target, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? 'dir' : 'file',
      }));
      return { ok: true, dir, entries };
    },
  };

  const fsRead: DoomBotTool<any, any> = {
    name: 'fs_read',
    description: 'Read a UTF-8 text file inside the agent workspace.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({
      filePath: z.string().describe('Relative file path inside the workspace'),
      maxChars: z.number().int().min(100).max(100_000).default(16_000),
    }),
    execute: ({ filePath, maxChars }, ctx) => {
      const target = resolveWorkspacePath(ctx.workspaceDir, filePath, allowEscape);
      if (!fs.existsSync(target)) {
        return { ok: false, error: `File not found: ${filePath}` };
      }
      const raw = fs.readFileSync(target, 'utf8');
      const truncated = raw.length > maxChars;
      return {
        ok: true,
        filePath,
        truncated,
        content: truncated ? raw.slice(0, maxChars) : raw,
      };
    },
  };

  const fsWrite: DoomBotTool<any, any> = {
    name: 'fs_write',
    description: 'Write or overwrite a UTF-8 text file inside the agent workspace.',
    scope: 'write',
    risk: 'medium',
    inputSchema: z.object({
      filePath: z.string().describe('Relative file path inside the workspace'),
      content: z.string().describe('Text content to write'),
    }),
    execute: ({ filePath, content }, ctx) => {
      const target = resolveWorkspacePath(ctx.workspaceDir, filePath, allowEscape);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      return { ok: true, filePath, bytes: Buffer.byteLength(content, 'utf8') };
    },
  };

  const fsSearch: DoomBotTool<any, any> = {
    name: 'fs_search',
    description: 'Search text files inside the workspace for a case-insensitive substring.',
    scope: 'read',
    risk: 'low',
    inputSchema: z.object({
      query: z.string().min(1).describe('Text to search for'),
      maxResults: z.number().int().min(1).max(50).default(20),
    }),
    execute: ({ query, maxResults }, ctx) => {
      const needle = query.toLowerCase();
      const hits: Array<{ file: string; line: number; text: string }> = [];
      const root = path.resolve(ctx.workspaceDir);

      const walk = (currentDir: string): void => {
        if (hits.length >= maxResults) return;
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
          if (hits.length >= maxResults) return;
          if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'sessions') {
            continue;
          }
          const full = path.join(currentDir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile() && /\.(md|txt|json|ts|js|yaml|yml)$/i.test(entry.name)) {
            const text = fs.readFileSync(full, 'utf8');
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (hits.length >= maxResults) break;
              const line = lines[i] ?? '';
              if (line.toLowerCase().includes(needle)) {
                hits.push({
                  file: path.relative(root, full),
                  line: i + 1,
                  text: line.trim().slice(0, 200),
                });
              }
            }
          }
        }
      };

      walk(root);
      return { ok: true, query, hits };
    },
  };

  const memoryRecall: DoomBotTool<any, any> = {
    name: 'memory_recall',
    description: 'Search Doom Bot daily and long-term Markdown memory for relevant facts.',
    scope: 'memory',
    risk: 'low',
    inputSchema: z.object({
      query: z.string().describe('Keywords or topic to recall'),
      limit: z.number().int().min(1).max(20).default(5),
    }),
    execute: ({ query, limit }) => {
      const results = options.memory.search(query, limit);
      return {
        ok: true,
        results: results.map((r) => ({
          id: r.entry.id,
          tier: r.entry.tier,
          score: r.score,
          content: r.entry.content,
          source: r.entry.source,
          tags: r.entry.tags,
          timestamp: r.entry.timestamp,
        })),
      };
    },
  };

  const memoryWrite: DoomBotTool<any, any> = {
    name: 'memory_write',
    description: 'Save a fact or observation to daily log or curated long-term MEMORY.md.',
    scope: 'memory',
    risk: 'low',
    inputSchema: z.object({
      content: z.string().min(1).describe('Clear, concise fact to remember'),
      tier: z.enum(['daily', 'long-term']).default('daily'),
      tags: z.array(z.string()).default([]),
    }),
    execute: ({ content, tier, tags }, ctx) => {
      const entry = options.memory.remember({
        content,
        tier,
        source: ctx.callSource,
        sessionId: ctx.sessionId,
        tags,
      });
      return { ok: true, id: entry.id, tier: entry.tier };
    },
  };

  const shellExec: DoomBotTool<any, any> = {
    name: 'shell_exec',
    description: 'Execute a shell command inside the workspace directory (disabled unless policy allows).',
    scope: 'exec',
    risk: 'high',
    inputSchema: z.object({
      command: z.string().min(1).describe('Executable name'),
      args: z.array(z.string()).default([]).describe('Arguments array'),
      timeoutMs: z.number().int().min(100).max(60_000).default(10_000),
    }),
    execute: async ({ command, args, timeoutMs }, ctx) => {
      const { stdout, stderr } = await execFileAsync(command, args, {
        cwd: ctx.workspaceDir,
        timeout: timeoutMs,
        maxBuffer: 512_000,
      });
      return { ok: true, stdout: stdout.slice(0, 8000), stderr: stderr.slice(0, 4000) };
    },
  };

  return [fsList, fsRead, fsWrite, fsSearch, memoryRecall, memoryWrite, shellExec];
}
