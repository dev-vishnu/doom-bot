import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';

export type McpTransportConfig =
  | {
      type: 'http';
      url: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
    }
  | {
      type: 'stdio';
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      timeoutMs?: number;
    };

export interface McpToolSchema {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: any;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 Client.
 * Supports both remote HTTP MCP endpoints and local stdio subprocess servers.
 */
export class McpClient {
  private readonly config: McpTransportConfig;
  private nextId = 1;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private initialized = false;

  constructor(config: McpTransportConfig) {
    this.config = config;
  }

  async connect(): Promise<{ serverInfo?: Record<string, unknown> }> {
    if (this.initialized) return {};
    if (this.config.type === 'stdio') {
      this.startStdio();
    }
    const init = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'doom-bot', version: '0.1.0' },
    });
    await this.notify('notifications/initialized', {});
    this.initialized = true;
    return init ?? {};
  }

  async listTools(): Promise<McpToolSchema[]> {
    const res = await this.request('tools/list', {});
    return Array.isArray(res?.tools) ? (res.tools as McpToolSchema[]) : [];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    return this.request('tools/call', { name, arguments: args });
  }

  async ping(): Promise<boolean> {
    try {
      await this.request('ping', {});
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error('MCP client closed'));
      this.pending.delete(id);
    }
    this.rl?.close();
    this.rl = null;
    if (this.proc) {
      this.proc.kill('SIGTERM');
      this.proc = null;
    }
    this.initialized = false;
  }

  private startStdio(): void {
    if (this.config.type !== 'stdio') return;
    const proc = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: { ...process.env, ...this.config.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    const rl = readline.createInterface({ input: proc.stdout });
    this.rl = rl;

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(trimmed) as JsonRpcResponse;
      } catch {
        return;
      }
      if (typeof msg.id !== 'number') return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) {
        waiter.reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
      } else {
        waiter.resolve(msg.result);
      }
    });

    proc.once('exit', (code) => {
      for (const [id, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`MCP stdio process exited with code ${code ?? 'null'}`));
        this.pending.delete(id);
      }
    });
  }

  private async request(method: string, params: Record<string, unknown>): Promise<any> {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    const timeoutMs = this.config.timeoutMs ?? 15_000;

    if (this.config.type === 'http') {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(this.config.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...this.config.headers,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`MCP HTTP ${res.status}: ${res.statusText}`);
        }
        const json = (await res.json()) as JsonRpcResponse;
        if (json.error) {
          throw new Error(`MCP error ${json.error.code}: ${json.error.message}`);
        }
        return json.result;
      } finally {
        clearTimeout(timer);
      }
    }

    if (!this.proc) {
      throw new Error('MCP stdio process is not running');
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    const payload = { jsonrpc: '2.0', method, params };
    if (this.config.type === 'http') {
      try {
        await fetch(this.config.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.config.headers,
          },
          body: JSON.stringify(payload),
        });
      } catch {
        // Notifications are best-effort.
      }
      return;
    }
    this.proc?.stdin.write(`${JSON.stringify(payload)}\n`);
  }
}
