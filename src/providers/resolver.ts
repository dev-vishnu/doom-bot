import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { ConfigError } from '../core/errors.js';
import type { ModelConfig } from '../core/types.js';
import { createMockModel } from './mock-model.js';

/**
 * Resolves a Doom Bot `ModelConfig` into a Vercel AI SDK v7 `LanguageModel`.
 * Host apps can either supply an already-constructed `instance` directly or
 * choose a provider name (`openai`, `anthropic`, `google`, `openai-compatible`, `mock`).
 */
export function resolveLanguageModel(
  config: ModelConfig,
  env: NodeJS.ProcessEnv = process.env,
): LanguageModel {
  if (config.instance) {
    return config.instance;
  }

  switch (config.provider) {
    case 'mock':
      return createMockModel(config.model);

    case 'openai': {
      const provider = createOpenAI({
        apiKey: config.apiKey ?? env.OPENAI_API_KEY,
        baseURL: config.baseURL,
      });
      return provider(config.model);
    }

    case 'openai-compatible': {
      const baseURL = config.baseURL ?? env.DOOM_BASE_URL ?? 'http://127.0.0.1:11434/v1';
      const provider = createOpenAI({
        apiKey: config.apiKey ?? env.OPENAI_API_KEY ?? 'local-dev-key',
        baseURL,
      });
      return provider.chat(config.model);
    }

    case 'anthropic': {
      const provider = createAnthropic({
        apiKey: config.apiKey ?? env.ANTHROPIC_API_KEY,
        baseURL: config.baseURL,
      });
      return provider(config.model);
    }

    case 'google': {
      const provider = createGoogleGenerativeAI({
        apiKey: config.apiKey ?? env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GEMINI_API_KEY,
        baseURL: config.baseURL,
      });
      return provider(config.model);
    }

    default:
      throw new ConfigError(`Unsupported model provider: "${String(config.provider)}"`);
  }
}
