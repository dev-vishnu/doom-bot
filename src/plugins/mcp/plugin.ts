import { z } from 'zod';
import type { CapabilityScope, DoomPlugin, RiskTier } from '../../core/types.js';
import { definePlugin } from '../../sdk/plugin.js';
import { McpClient, type McpTransportConfig } from './client.js';

export interface McpPluginOptions {
  name: string;
  version?: string;
  transport: McpTransportConfig;
  /** Optional prefix for imported tool names, e.g. `gh_` -> `gh_list_issues`. */
  prefix?: string;
  /** Policy scope assigned to imported MCP tools (default: `external`). */
  scope?: CapabilityScope;
  /** Policy risk tier assigned to imported MCP tools (default: `medium`). */
  risk?: RiskTier;
}

/**
 * Turns ANY Model Context Protocol (MCP) server (local stdio or remote HTTP)
 * into a first-class Doom Bot plugin with least-privilege policy enforcement.
 */
export function createMcpPlugin(options: McpPluginOptions): DoomPlugin {
  const client = new McpClient(options.transport);
  const scope = options.scope ?? 'external';
  const risk = options.risk ?? 'medium';
  const prefix = options.prefix ?? `${options.name}_`;

  return definePlugin({
    name: `mcp:${options.name}`,
    version: options.version ?? '1.0.0',
    description: `MCP bridge (${options.transport.type}) connected to "${options.name}"`,
    setup: async (ctx) => {
      await client.connect();
      const mcpTools = await client.listTools();

      for (const toolDef of mcpTools) {
        const localName = `${prefix}${toolDef.name}`;
        ctx.registerTool({
          name: localName,
          description: toolDef.description ?? `MCP tool "${toolDef.name}" from ${options.name}`,
          scope,
          risk,
          inputSchema: z.record(z.string(), z.unknown()),
          execute: async (input) => {
            return client.callTool(toolDef.name, input);
          },
        });
      }

      ctx.emit('mcp.connected', {
        name: options.name,
        transport: options.transport.type,
        tools: mcpTools.length,
      });
    },
    teardown: async () => {
      await client.close();
    },
  });
}
