import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const zeroUsage = {
  inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 18, text: 18, reasoning: undefined },
};

function makeTextChunks(text: string) {
  const words = text.split(/(\s+)/);
  const chunks: Array<any> = [{ type: 'text-start', id: 'txt-1' }];
  for (const word of words) {
    if (!word) continue;
    chunks.push({ type: 'text-delta', id: 'txt-1', delta: word });
  }
  chunks.push({ type: 'text-end', id: 'txt-1' });
  chunks.push({
    type: 'finish',
    finishReason: { unified: 'stop', raw: undefined },
    usage: zeroUsage,
  });
  return chunks;
}

function getLastUserText(prompt: any[]): string {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const msg = prompt[i];
    if (msg?.role !== 'user') continue;
    if (typeof msg.content === 'string') return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter((p: any) => p.type === 'text')
        .map((p: any) => p.text)
        .join(' ');
    }
  }
  return '';
}

function hasToolResultAfterLastUser(prompt: any[]): { found: boolean; summary: string } {
  let lastUserIdx = -1;
  for (let i = prompt.length - 1; i >= 0; i--) {
    if (prompt[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const toolMessages = prompt.slice(lastUserIdx + 1).filter((m: any) => m?.role === 'tool');
  if (toolMessages.length === 0) return { found: false, summary: '' };

  const parts: string[] = [];
  for (const tm of toolMessages) {
    for (const part of tm.content ?? []) {
      const value = part.output?.value ?? part.output ?? part.result;
      parts.push(`${part.toolName}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
    }
  }
  return { found: true, summary: parts.join('\n') };
}

/**
 * Built-in zero-key offline driver powered by Vercel AI SDK `MockLanguageModelV4`.
 * Makes `doom-bot` feel responsive out of the box and supports scripted demo triggers:
 *   - "list files" -> calls `fs_list`
 *   - "remember: <fact>" -> calls `memory_write`
 *   - "recall <query>" -> calls `memory_recall`
 */
export function createMockModel(modelId = 'mock-fast'): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'doom-mock',
    modelId,
    doStream: async ({ prompt, tools }) => {
      const userText = getLastUserText(prompt);
      const toolState = hasToolResultAfterLastUser(prompt);

      if (toolState.found) {
        return {
          stream: simulateReadableStream({
            initialDelayInMs: 0,
            chunkDelayInMs: 0,
            chunks: makeTextChunks(`Done. Tool result:\n${toolState.summary}`),
          }),
        };
      }

      const toolNames = new Set((tools ?? []).map((t: any) => t.name));
      const lower = userText.toLowerCase();

      if (lower.startsWith('remember:') && toolNames.has('memory_write')) {
        const fact = userText.slice('remember:'.length).trim();
        return {
          stream: simulateReadableStream({
            initialDelayInMs: 0,
            chunkDelayInMs: 0,
            chunks: [
              {
                type: 'tool-call',
                toolCallId: `call_${Date.now()}`,
                toolName: 'memory_write',
                input: JSON.stringify({ content: fact, tier: 'long-term', tags: ['user-note'] }),
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: undefined },
                usage: zeroUsage,
              },
            ],
          }),
        };
      }

      if (lower.startsWith('recall ') && toolNames.has('memory_recall')) {
        const query = userText.slice('recall '.length).trim();
        return {
          stream: simulateReadableStream({
            initialDelayInMs: 0,
            chunkDelayInMs: 0,
            chunks: [
              {
                type: 'tool-call',
                toolCallId: `call_${Date.now()}`,
                toolName: 'memory_recall',
                input: JSON.stringify({ query, limit: 5 }),
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: undefined },
                usage: zeroUsage,
              },
            ],
          }),
        };
      }

      if (lower.includes('list files') && toolNames.has('fs_list')) {
        return {
          stream: simulateReadableStream({
            initialDelayInMs: 0,
            chunkDelayInMs: 0,
            chunks: [
              {
                type: 'tool-call',
                toolCallId: `call_${Date.now()}`,
                toolName: 'fs_list',
                input: JSON.stringify({ dir: '.' }),
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: undefined },
                usage: zeroUsage,
              },
            ],
          }),
        };
      }

      const reply = `[doom-bot mock] Heard: "${userText}". Plug in OpenAI, Anthropic, Google Gemini, or any OpenAI-compatible model via DOOM_PROVIDER/API keys for live reasoning.`;
      return {
        stream: simulateReadableStream({
          initialDelayInMs: 0,
          chunkDelayInMs: 0,
          chunks: makeTextChunks(reply),
        }),
      };
    },
  });
}
