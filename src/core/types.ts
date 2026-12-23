import type { z } from 'zod';
import type { LanguageModel } from 'ai';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type CapabilityScope = 'read' | 'write' | 'exec' | 'network' | 'external' | 'memory';

export type RiskTier = 'low' | 'medium' | 'high' | 'critical';

export type PolicyAction = 'allow' | 'deny' | 'ask';

export type ProviderKind = 'mock' | 'openai' | 'anthropic' | 'google' | 'openai-compatible';

export interface ModelConfig {
  provider: ProviderKind;
  model: string;
  apiKey?: string;
  baseURL?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** Optional pre-built AI SDK LanguageModel injected directly by host apps. */
  instance?: LanguageModel;
}

export interface PolicyRule {
  tool: string;
  action: PolicyAction;
  reason?: string;
}

export interface PolicyConfig {
  defaultAction: PolicyAction;
  maxRiskWithoutApproval: RiskTier;
  allowedScopes: CapabilityScope[];
  deniedTools: string[];
  rules: PolicyRule[];
  allowShellExec: boolean;
  allowPathEscape: boolean;
}

export interface GatewayConfig {
  host: string;
  port: number;
  corsOrigin: string;
  apiToken?: string;
}

export interface HeartbeatConfig {
  enabled: boolean;
  intervalMs: number;
}

export interface DoomBotConfig {
  name: string;
  workspaceDir: string;
  maxSteps: number;
  maxContextChars: number;
  maxSessionMessages: number;
  model: ModelConfig;
  policy: PolicyConfig;
  gateway: GatewayConfig;
  heartbeat: HeartbeatConfig;
}

export interface ToolContext {
  sessionId: string;
  workspaceDir: string;
  signal?: AbortSignal;
  metadata?: Record<string, unknown>;
  callSource: 'agent' | 'heartbeat' | 'plugin' | 'cli';
}

export interface DoomBotTool<TInput extends z.ZodType = z.ZodType, TOutput = unknown> {
  name: string;
  description: string;
  inputSchema: TInput;
  scope: CapabilityScope;
  risk: RiskTier;
  /** Optional source plugin name when registered by an external app. */
  plugin?: string;
  execute: (input: z.infer<TInput>, ctx: ToolContext) => Promise<TOutput> | TOutput;
}

export interface PolicyDecision {
  tool: string;
  scope: CapabilityScope;
  risk: RiskTier;
  action: PolicyAction;
  reason: string;
  ruleMatched?: string;
}

export interface ApprovalRequest {
  sessionId: string;
  tool: string;
  scope: CapabilityScope;
  risk: RiskTier;
  input: unknown;
  reason: string;
}

export type ApprovalHandler = (request: ApprovalRequest) => Promise<boolean> | boolean;

export interface SkillDefinition {
  name: string;
  description: string;
  triggers: string[];
  tags: string[];
  instructions: string;
  sourcePath: string;
  plugin?: string;
}

export interface MemoryEntry {
  id: string;
  tier: 'daily' | 'long-term';
  content: string;
  timestamp: string;
  source: string;
  sessionId?: string;
  tags: string[];
}

export interface MemorySearchResult {
  entry: MemoryEntry;
  score: number;
}

export interface WorkspaceIdentity {
  soul: string;
  agents: string;
  user: string;
  heartbeat: string;
  loadedAt: number;
}

export type ChannelMessageHandler = (message: InboundMessage) => Promise<OutboundMessage>;

export interface InboundMessage {
  channel: string;
  sessionId: string;
  text: string;
  senderId?: string;
  metadata?: Record<string, unknown>;
}

export interface OutboundMessage {
  sessionId: string;
  text: string;
  steps: number;
  durationMs: number;
  finishReason: string;
  usage?: TokenUsage;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ChannelAdapter {
  name: string;
  description?: string;
  start: (onMessage: ChannelMessageHandler) => Promise<void> | void;
  stop?: () => Promise<void> | void;
}

export interface GatewayRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse, params: RouteParams) => Promise<void> | void;
}

export interface RouteParams {
  body: unknown;
  query: URLSearchParams;
  url: URL;
}

export interface ScheduledJob {
  name: string;
  intervalMs: number;
  prompt?: string;
  run?: () => Promise<void> | void;
}

export interface PluginContext {
  registerTool: <TInput extends z.ZodType, TOutput>(tool: DoomBotTool<TInput, TOutput>) => void;
  registerSkill: (skill: Omit<SkillDefinition, 'sourcePath'> & { sourcePath?: string }) => void;
  registerChannel: (channel: ChannelAdapter) => void;
  registerRoute: (route: GatewayRoute) => void;
  registerJob: (job: ScheduledJob) => void;
  workspaceDir: string;
  emit: <K extends keyof DoomEventMap>(type: K, payload: DoomEventMap[K]) => void;
}

export interface DoomPlugin {
  name: string;
  version: string;
  description?: string;
  tools?: DoomBotTool<any, any>[];
  skills?: Array<Omit<SkillDefinition, 'sourcePath'> & { sourcePath?: string }>;
  channels?: ChannelAdapter[];
  routes?: GatewayRoute[];
  jobs?: ScheduledJob[];
  setup?: (ctx: PluginContext) => Promise<void> | void;
  teardown?: () => Promise<void> | void;
}

export interface DoomEventMap {
  'turn.start': { sessionId: string; prompt: string; source: string };
  'turn.delta': { sessionId: string; delta: string };
  'turn.end': { sessionId: string; text: string; steps: number; durationMs: number; finishReason: string; usage?: TokenUsage };
  'turn.error': { sessionId: string; error: string };
  'context.built': { sessionId: string; chars: number; skills: string[]; memories: number; toolsEager?: number; toolsDeferred?: number; prefixHash?: string };
  'policy.decision': PolicyDecision & { sessionId: string };
  'tool.call': { sessionId: string; tool: string; scope: CapabilityScope; input: unknown };
  'tool.result': { sessionId: string; tool: string; durationMs: number; ok: boolean; error?: string };
  'memory.write': { tier: 'daily' | 'long-term'; source: string; tags: string[] };
  'memory.flush': { sessionId: string; savedCount: number };
  'session.compacted': { sessionId: string; before: number; after: number; charsBefore?: number; charsAfter?: number };
  'plugin.loaded': { name: string; version: string; tools: number; skills: number; channels: number; routes: number };
  'plugin.unloaded': { name: string };
  'heartbeat.tick': { timestamp: string; jobsTriggered: number };
  'heartbeat.job': { name: string; ok: boolean; durationMs: number; error?: string };
  'subagent.spawn': { id: string; parentSessionId: string; role: string; depth: number; mode: 'sync' | 'parallel' | 'background' };
  'subagent.end': { id: string; parentSessionId: string; role: string; status: 'done' | 'error' | 'killed'; durationMs: number; steps: number };
  'subagent.error': { id: string; role: string; error: string };
  'goal.start': { goalId: string; objective: string; taskCount: number };
  'goal.step': { goalId: string; taskId: string; title: string; status: string; attempt: number };
  'goal.verify': { goalId: string; taskId: string; passed: boolean; note: string };
  'goal.end': { goalId: string; objective: string; status: 'done' | 'partial' | 'failed'; completed: number; total: number; durationMs: number };
  'task.updated': { id: string; title: string; status: string; owner?: string };
  'hook.blocked': { hook: string; reason: string; target?: string };
  'mcp.connected': { name: string; transport: 'stdio' | 'http'; tools: number };
}

export interface TraceEvent<K extends keyof DoomEventMap = keyof DoomEventMap> {
  id: number;
  type: K;
  timestamp: string;
  payload: DoomEventMap[K];
}
