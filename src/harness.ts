import { resolveConfig, type PartialDoomBotConfig } from './core/config.js';
import { EventBus } from './core/event-bus.js';
import type {
  ApprovalHandler,
  DoomBotConfig,
  DoomPlugin,
  OutboundMessage,
} from './core/types.js';
import { DoomDatabase } from './db/sqlite-store.js';
import { startGatewayServer, type GatewayOptions, type RunningGateway } from './gateway/server.js';
import { PolicyEngine } from './policy/engine.js';
import { resolveLanguageModel } from './providers/resolver.js';
import { DoomAgent, type RunOptions } from './runtime/agent.js';
import { ContextAssembler } from './runtime/context-assembler.js';
import { SessionStore } from './runtime/session-store.js';
import { SubAgentManager } from './runtime/subagent-manager.js';
import { TaskStore } from './runtime/task-store.js';
import { AutonomousRunner } from './runtime/autonomous-loop.js';
import { HeartbeatScheduler } from './scheduler/heartbeat.js';
import { PluginManager, type LoadedPluginInfo } from './sdk/manager.js';
import { createBuiltinTools } from './tools/builtins.js';
import { createSubAgentTools } from './tools/subagent-tools.js';
import { createTaskAndGoalTools } from './tools/task-tools.js';
import { ToolRegistry } from './tools/registry.js';
import { bootstrapWorkspace } from './workspace/bootstrap.js';
import { IdentityLoader } from './workspace/identity.js';
import { MemoryEngine } from './workspace/memory.js';
import { SkillRegistry } from './workspace/skills.js';

export interface DoctorReport {
  ok: boolean;
  name: string;
  workspaceDir: string;
  provider: string;
  model: string;
  files: Record<string, boolean>;
  tools: number;
  skills: number;
  plugins: number;
  memory: { total: number; longTerm: number; daily: number };
  warnings: string[];
}

export interface DoomBot {
  readonly config: DoomBotConfig;
  readonly eventBus: EventBus;
  readonly db: DoomDatabase;
  readonly identity: IdentityLoader;
  readonly memory: MemoryEngine;
  readonly skills: SkillRegistry;
  readonly policy: PolicyEngine;
  readonly tools: ToolRegistry;
  readonly sessions: SessionStore;
  readonly agent: DoomAgent;
  readonly subAgents: SubAgentManager;
  readonly tasks: TaskStore;
  readonly goals: AutonomousRunner;
  readonly scheduler: HeartbeatScheduler;
  readonly plugins: PluginManager;
  use: (plugin: DoomPlugin) => Promise<LoadedPluginInfo>;
  run: (input: string | RunOptions) => Promise<OutboundMessage>;
  getActiveProviderInfo: () => { provider: string; model: string; source: 'vault' | 'env/config'; keyHint?: string };
  setApprovalHandler: (handler: ApprovalHandler | undefined) => void;
  startGateway: (options?: GatewayOptions) => Promise<RunningGateway>;
  startHeartbeat: () => void;
  doctor: () => DoctorReport;
  close: () => Promise<void>;
}

export type CreateDoomBotOptions = PartialDoomBotConfig & {
  model?: PartialDoomBotConfig['model'] & { instance?: DoomBotConfig['model']['instance'] };
  approvalHandler?: ApprovalHandler;
  autoBootstrap?: boolean;
  includeBuiltinTools?: boolean;
  allowSubAgents?: boolean;
  maxSubAgentDepth?: number;
  maxConcurrentSubAgents?: number;
};

/**
 * Primary entrypoint for Doom Bot — creates a self-contained, snappy,
 * OpenClaw-inspired agent harness powered by the Vercel AI SDK v7.
 */
export function createDoomBot(options: CreateDoomBotOptions = {}): DoomBot {
  const config = resolveConfig(options);

  if (options.autoBootstrap !== false) {
    bootstrapWorkspace(config.workspaceDir);
  }

  const eventBus = new EventBus(500);
  const db = new DoomDatabase({ workspaceDir: config.workspaceDir });
  const identity = new IdentityLoader(config.workspaceDir);
  const memory = new MemoryEngine(config.workspaceDir, eventBus);
  db.syncMemories(memory.list());
  eventBus.on('memory.write', () => {
    const latest = memory.list().at(-1);
    if (latest) db.upsertMemory(latest);
  });

  const skills = new SkillRegistry(config.workspaceDir);
  const policy = new PolicyEngine(config.policy, eventBus, options.approvalHandler);
  const tools = new ToolRegistry(policy, eventBus);

  if (options.includeBuiltinTools !== false) {
    for (const tool of createBuiltinTools({
      memory,
      allowPathEscape: config.policy.allowPathEscape,
    })) {
      tools.register(tool);
    }
  }

  const sessions = new SessionStore(config.workspaceDir, config.maxSessionMessages, eventBus);
  const assembler = new ContextAssembler({
    identity,
    memory,
    skills,
    maxChars: config.maxContextChars,
  });

  const activeVaultKey = config.model.instance ? undefined : db.getActiveApiKey();
  const model = resolveLanguageModel(
    activeVaultKey
      ? {
          ...config.model,
          provider: activeVaultKey.provider,
          model: activeVaultKey.model,
          apiKey: activeVaultKey.apiKey,
          baseURL: activeVaultKey.baseURL,
        }
      : config.model,
  );
  const agent = new DoomAgent({
    config,
    model,
    sessions,
    assembler,
    tools,
    memory,
    eventBus,
  });

  const subAgents = new SubAgentManager({
    config,
    model,
    identity,
    memory,
    skills,
    tools,
    sessions,
    eventBus,
    maxDepth: options.maxSubAgentDepth,
    maxConcurrent: options.maxConcurrentSubAgents,
  });

  if (options.allowSubAgents !== false) {
    for (const tool of createSubAgentTools(subAgents)) {
      tools.register(tool);
    }
  }

  const tasks = new TaskStore(config.workspaceDir, eventBus);
  const goals = new AutonomousRunner({ tasks, subAgents, memory, eventBus });
  for (const tool of createTaskAndGoalTools(tasks, goals)) {
    tools.register(tool);
  }

  const run = (input: string | RunOptions): Promise<OutboundMessage> => {
    if (typeof input === 'string') {
      return agent.run({ prompt: input });
    }
    return agent.run(input);
  };

  const scheduler = new HeartbeatScheduler({
    identity,
    eventBus,
    runPrompt: async (prompt, sessionId) => {
      await agent.run({ prompt, sessionId, source: 'heartbeat' });
    },
  });

  const plugins = new PluginManager({
    tools,
    skills,
    eventBus,
    workspaceDir: config.workspaceDir,
    onMessage: (msg) =>
      agent.run({
        sessionId: `${msg.channel}:${msg.sessionId}`,
        prompt: msg.text,
        source: 'plugin',
        metadata: { channel: msg.channel, senderId: msg.senderId, ...msg.metadata },
      }),
    onRegisterJob: (job, pluginName) => scheduler.register(job, pluginName),
    onUnregisterJob: (pluginName) => scheduler.unregisterByPlugin(pluginName),
  });

  let gatewayHandle: RunningGateway | null = null;

  const bot: DoomBot = {
    config,
    eventBus,
    db,
    identity,
    memory,
    skills,
    policy,
    tools,
    sessions,
    agent,
    subAgents,
    tasks,
    goals,
    scheduler,
    plugins,
    use: (plugin) => plugins.load(plugin),
    run,
    getActiveProviderInfo: () => {
      const vault = db.getActiveApiKey();
      if (vault && !config.model.instance) {
        return {
          provider: vault.provider,
          model: vault.model,
          source: 'vault',
          keyHint: vault.keyHint,
        };
      }
      return {
        provider: config.model.provider,
        model: config.model.model,
        source: 'env/config',
      };
    },
    setApprovalHandler: (handler) => policy.setApprovalHandler(handler),
    startGateway: async (gwOptions) => {
      gatewayHandle = await startGatewayServer(bot, gwOptions);
      return gatewayHandle;
    },
    startHeartbeat: () => {
      scheduler.start(config.heartbeat.intervalMs);
    },
    doctor: () => {
      const files = {
        'SOUL.md': identity.readFile('SOUL.md').length > 0,
        'AGENTS.md': identity.readFile('AGENTS.md').length > 0,
        'USER.md': identity.readFile('USER.md').length > 0,
        'MEMORY.md': identity.readFile('MEMORY.md').length > 0,
        'HEARTBEAT.md': identity.readFile('HEARTBEAT.md').length > 0,
      };
      const warnings: string[] = [];
      if (config.model.provider === 'mock' && !db.getActiveApiKey()) {
        warnings.push('Using offline mock model. Add an encrypted API key in the Control UI Vault or set DOOM_PROVIDER.');
      }
      if (config.policy.allowShellExec) {
        warnings.push('shell_exec is enabled — ensure workspace is isolated.');
      }
      if (config.policy.allowPathEscape) {
        warnings.push('allowPathEscape is enabled — tools can read/write outside workspaceDir.');
      }
      return {
        ok: files['SOUL.md'] && files['AGENTS.md'],
        name: config.name,
        workspaceDir: config.workspaceDir,
        provider: config.model.provider,
        model: config.model.model,
        files,
        tools: tools.list().length,
        skills: skills.list().length,
        plugins: plugins.list().length,
        memory: memory.stats(),
        warnings,
      };
    },
    close: async () => {
      scheduler.stop();
      subAgents.killAll();
      await plugins.unloadAll();
      if (gatewayHandle) {
        await gatewayHandle.close();
        gatewayHandle = null;
      }
      db.close();
    },
  };

  return bot;
}
