import type { z } from 'zod';
import type {
  ChannelAdapter,
  DoomBotTool,
  DoomPlugin,
  GatewayRoute,
  ScheduledJob,
} from '../core/types.js';

/**
 * Identity helper giving app authors full TypeScript inference when plugging
 * their application into the Doom Bot harness.
 */
export function definePlugin(plugin: DoomPlugin): DoomPlugin {
  if (!plugin.name || !plugin.name.trim()) {
    throw new Error('Plugin must declare a non-empty name.');
  }
  return plugin;
}

export function defineTool<TInput extends z.ZodType, TOutput>(
  tool: DoomBotTool<TInput, TOutput>,
): DoomBotTool<TInput, TOutput> {
  return tool;
}

export function defineChannel(channel: ChannelAdapter): ChannelAdapter {
  return channel;
}

export function defineRoute(route: GatewayRoute): GatewayRoute {
  return route;
}

export function defineJob(job: ScheduledJob): ScheduledJob {
  return job;
}
