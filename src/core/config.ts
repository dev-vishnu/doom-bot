import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from './errors.js';
import type { DoomBotConfig } from './types.js';

const CapabilityScopeSchema = z.enum(['read', 'write', 'exec', 'network', 'external', 'memory']);
const RiskTierSchema = z.enum(['low', 'medium', 'high', 'critical']);
const PolicyActionSchema = z.enum(['allow', 'deny', 'ask']);
const ProviderKindSchema = z.enum(['mock', 'openai', 'anthropic', 'google', 'openai-compatible']);

export const ConfigSchema = z.object({
  name: z.string().min(1).default('Doom Bot'),
  workspaceDir: z.string().min(1).default('./workspace'),
  maxSteps: z.number().int().min(1).max(50).default(8),
  maxContextChars: z.number().int().min(1000).default(32000),
  maxSessionMessages: z.number().int().min(4).default(60),
  model: z
    .object({
      provider: ProviderKindSchema.default('mock'),
      model: z.string().min(1).default('mock-fast'),
      apiKey: z.string().optional(),
      baseURL: z.string().optional(),
      temperature: z.number().min(0).max(2).optional(),
      maxOutputTokens: z.number().int().min(64).max(32768).default(2048),
    })
    .default({ provider: 'mock', model: 'mock-fast', maxOutputTokens: 2048 }),
  policy: z
    .object({
      defaultAction: PolicyActionSchema.default('allow'),
      maxRiskWithoutApproval: RiskTierSchema.default('medium'),
      allowedScopes: z.array(CapabilityScopeSchema).default(['read', 'write', 'memory', 'external']),
      deniedTools: z.array(z.string()).default([]),
      rules: z
        .array(
          z.object({
            tool: z.string().min(1),
            action: PolicyActionSchema,
            reason: z.string().optional(),
          }),
        )
        .default([]),
      allowShellExec: z.boolean().default(false),
      allowPathEscape: z.boolean().default(false),
    })
    .default({
      defaultAction: 'allow',
      maxRiskWithoutApproval: 'medium',
      allowedScopes: ['read', 'write', 'memory', 'external'],
      deniedTools: [],
      rules: [],
      allowShellExec: false,
      allowPathEscape: false,
    }),
  gateway: z
    .object({
      host: z.string().default('127.0.0.1'),
      port: z.number().int().min(0).max(65535).default(4242),
      corsOrigin: z.string().default('*'),
      apiToken: z.string().optional(),
    })
    .default({ host: '127.0.0.1', port: 4242, corsOrigin: '*' }),
  heartbeat: z
    .object({
      enabled: z.boolean().default(false),
      intervalMs: z.number().int().min(1000).default(60000),
    })
    .default({ enabled: false, intervalMs: 60000 }),
});

export type PartialDoomBotConfig = z.input<typeof ConfigSchema>;

export function resolveConfig(
  overrides: PartialDoomBotConfig & { model?: PartialDoomBotConfig['model'] & { instance?: DoomBotConfig['model']['instance'] } } = {},
  env: NodeJS.ProcessEnv = process.env,
): DoomBotConfig {
  const modelInstance = overrides.model && 'instance' in overrides.model ? overrides.model.instance : undefined;

  const envProvider = env.DOOM_PROVIDER as DoomBotConfig['model']['provider'] | undefined;
  const envModel = env.DOOM_MODEL;
  const envWorkspace = env.DOOM_WORKSPACE;
  const envPort = env.DOOM_PORT ? Number(env.DOOM_PORT) : undefined;
  const envBaseURL = env.DOOM_BASE_URL;
  const envToken = env.DOOM_GATEWAY_TOKEN;

  const merged = {
    ...overrides,
    workspaceDir: overrides.workspaceDir ?? envWorkspace ?? './workspace',
    model: {
      provider: overrides.model?.provider ?? envProvider ?? inferProviderFromEnv(env),
      model: overrides.model?.model ?? envModel ?? inferDefaultModel(overrides.model?.provider ?? envProvider ?? inferProviderFromEnv(env)),
      apiKey: overrides.model?.apiKey ?? env.DOOM_API_KEY,
      baseURL: overrides.model?.baseURL ?? envBaseURL,
      temperature: overrides.model?.temperature,
      maxOutputTokens: overrides.model?.maxOutputTokens,
    },
    gateway: {
      ...overrides.gateway,
      port: overrides.gateway?.port ?? (Number.isFinite(envPort) ? envPort : undefined),
      apiToken: overrides.gateway?.apiToken ?? envToken,
    },
  };

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    throw new ConfigError('Invalid Doom Bot configuration', {
      issues: parsed.error.issues,
    });
  }

  return {
    ...parsed.data,
    workspaceDir: path.resolve(parsed.data.workspaceDir),
    model: {
      ...parsed.data.model,
      instance: modelInstance,
    },
  };
}

export function loadConfigFile(filePath: string): PartialDoomBotConfig {
  if (!fs.existsSync(filePath)) {
    throw new ConfigError(`Config file not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw) as PartialDoomBotConfig;
  } catch (err) {
    throw new ConfigError(`Failed to parse JSON config "${filePath}": ${(err as Error).message}`);
  }
}

function inferProviderFromEnv(env: NodeJS.ProcessEnv): DoomBotConfig['model']['provider'] {
  if (env.OPENAI_API_KEY) return 'openai';
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.GOOGLE_GENERATIVE_AI_API_KEY || env.GEMINI_API_KEY) return 'google';
  return 'mock';
}

function inferDefaultModel(provider: DoomBotConfig['model']['provider']): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4.1-mini';
    case 'anthropic':
      return 'claude-sonnet-4-0';
    case 'google':
      return 'gemini-3.5-flash-lite';
    case 'openai-compatible':
      return 'llama3.2';
    default:
      return 'mock-fast';
  }
}
