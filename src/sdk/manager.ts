import { PluginError } from '../core/errors.js';
import type { EventBus } from '../core/event-bus.js';
import type {
  ChannelAdapter,
  ChannelMessageHandler,
  DoomBotTool,
  DoomPlugin,
  GatewayRoute,
  PluginContext,
  ScheduledJob,
  SkillDefinition,
} from '../core/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { SkillRegistry } from '../workspace/skills.js';

export interface LoadedPluginInfo {
  name: string;
  version: string;
  description?: string;
  tools: string[];
  skills: string[];
  channels: string[];
  routes: string[];
  jobs: string[];
}

interface InternalPluginRecord {
  plugin: DoomPlugin;
  info: LoadedPluginInfo;
  channelObjects: ChannelAdapter[];
  routeObjects: GatewayRoute[];
  jobNames: string[];
}

/**
 * Manages plugin lifecycle: validation, tool/skill/channel/route/job
 * registration, hot teardown, and inspection for the Gateway UI.
 */
export class PluginManager {
  private readonly records = new Map<string, InternalPluginRecord>();
  private readonly routes: GatewayRoute[] = [];
  private readonly channels = new Map<string, ChannelAdapter>();
  private readonly tools: ToolRegistry;
  private readonly skills: SkillRegistry;
  private readonly eventBus: EventBus;
  private readonly workspaceDir: string;
  private readonly onMessage: ChannelMessageHandler;
  private readonly onRegisterJob?: (job: ScheduledJob, pluginName: string) => void;
  private readonly onUnregisterJob?: (pluginName: string) => void;

  constructor(options: {
    tools: ToolRegistry;
    skills: SkillRegistry;
    eventBus: EventBus;
    workspaceDir: string;
    onMessage: ChannelMessageHandler;
    onRegisterJob?: (job: ScheduledJob, pluginName: string) => void;
    onUnregisterJob?: (pluginName: string) => void;
  }) {
    this.tools = options.tools;
    this.skills = options.skills;
    this.eventBus = options.eventBus;
    this.workspaceDir = options.workspaceDir;
    this.onMessage = options.onMessage;
    this.onRegisterJob = options.onRegisterJob;
    this.onUnregisterJob = options.onUnregisterJob;
  }

  async load(plugin: DoomPlugin): Promise<LoadedPluginInfo> {
    if (this.records.has(plugin.name)) {
      throw new PluginError(plugin.name, 'Plugin is already loaded');
    }

    const info: LoadedPluginInfo = {
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      tools: [],
      skills: [],
      channels: [],
      routes: [],
      jobs: [],
    };
    const channelObjects: ChannelAdapter[] = [];
    const routeObjects: GatewayRoute[] = [];
    const jobNames: string[] = [];

    const registerTool = (tool: DoomBotTool<any, any>): void => {
      this.tools.register({ ...tool, plugin: plugin.name });
      info.tools.push(tool.name);
    };

    const registerSkill = (skill: Omit<SkillDefinition, 'sourcePath'> & { sourcePath?: string }): void => {
      this.skills.register({ ...skill, plugin: plugin.name });
      info.skills.push(skill.name);
    };

    const registerChannel = (channel: ChannelAdapter): void => {
      this.channels.set(channel.name, channel);
      channelObjects.push(channel);
      info.channels.push(channel.name);
    };

    const registerRoute = (route: GatewayRoute): void => {
      this.routes.push(route);
      routeObjects.push(route);
      info.routes.push(`${route.method} ${route.path}`);
    };

    const registerJob = (job: ScheduledJob): void => {
      this.onRegisterJob?.(job, plugin.name);
      jobNames.push(job.name);
      info.jobs.push(job.name);
    };

    const ctx: PluginContext = {
      registerTool,
      registerSkill,
      registerChannel,
      registerRoute,
      registerJob,
      workspaceDir: this.workspaceDir,
      emit: (type, payload) => {
        this.eventBus.emit(type, payload);
      },
    };

    try {
      for (const tool of plugin.tools ?? []) registerTool(tool);
      for (const skill of plugin.skills ?? []) registerSkill(skill);
      for (const channel of plugin.channels ?? []) registerChannel(channel);
      for (const route of plugin.routes ?? []) registerRoute(route);
      for (const job of plugin.jobs ?? []) registerJob(job);

      await plugin.setup?.(ctx);

      for (const channel of channelObjects) {
        await channel.start(this.onMessage);
      }
    } catch (err) {
      // Roll back partial registrations cleanly.
      this.tools.unregisterByPlugin(plugin.name);
      this.skills.unregisterByPlugin(plugin.name);
      this.onUnregisterJob?.(plugin.name);
      for (const ch of channelObjects) this.channels.delete(ch.name);
      for (const r of routeObjects) {
        const idx = this.routes.indexOf(r);
        if (idx >= 0) this.routes.splice(idx, 1);
      }
      throw new PluginError(plugin.name, (err as Error).message);
    }

    this.records.set(plugin.name, { plugin, info, channelObjects, routeObjects, jobNames });
    this.eventBus.emit('plugin.loaded', {
      name: plugin.name,
      version: plugin.version,
      tools: info.tools.length,
      skills: info.skills.length,
      channels: info.channels.length,
      routes: info.routes.length,
    });

    return info;
  }

  async unload(name: string): Promise<boolean> {
    const record = this.records.get(name);
    if (!record) return false;

    for (const ch of record.channelObjects) {
      await ch.stop?.();
      this.channels.delete(ch.name);
    }
    await record.plugin.teardown?.();

    this.tools.unregisterByPlugin(name);
    this.skills.unregisterByPlugin(name);
    this.onUnregisterJob?.(name);

    for (const r of record.routeObjects) {
      const idx = this.routes.indexOf(r);
      if (idx >= 0) this.routes.splice(idx, 1);
    }

    this.records.delete(name);
    this.eventBus.emit('plugin.unloaded', { name });
    return true;
  }

  async unloadAll(): Promise<void> {
    const names = [...this.records.keys()].reverse();
    for (const name of names) {
      await this.unload(name);
    }
  }

  list(): LoadedPluginInfo[] {
    return [...this.records.values()].map((r) => ({ ...r.info }));
  }

  getRoutes(): GatewayRoute[] {
    return [...this.routes];
  }
}
