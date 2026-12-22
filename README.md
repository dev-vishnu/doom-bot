# Doom Bot

**A snappy, pluggable, OpenClaw-inspired general-purpose AI agent harness powered by the Vercel AI SDK v7.**

Doom Bot gives you the entire agent operating system for free — Markdown identity, tiered memory with provenance, hot-loaded `SKILL.md` playbooks, least-privilege tool policy enforcement, streaming runtime loop, proactive heartbeat scheduler, and a hub-and-spoke HTTP/SSE gateway with an embedded Control UI — so **any application can simply plug in and run.**

## OpenClaw Ideology

1. **The harness is the OS; the model is swappable intelligence.** Powered by **Vercel AI SDK v7** (`ai`), supporting OpenAI, Anthropic, Google Gemini, OpenAI-compatible local endpoints (Ollama, vLLM, OpenRouter), direct injected `LanguageModel` instances, and a zero-key offline `mock` driver.
2. **Markdown-as-Config.** Plain-text files in your workspace define identity, rules, memory, proactive tasks, and repeatable workflows — all mtime-cached and hot-reloaded with zero restarts:
   - `SOUL.md` — personality, voice, principles
   - `AGENTS.md` — operational rules and conventions
   - `USER.md` — user profile and preferences
   - `MEMORY.md` + `memory/YYYY-MM-DD.md` — curated long-term memory & daily logs with provenance
   - `HEARTBEAT.md` — proactive standing intents executed on schedule
   - `skills/<name>/SKILL.md` — discoverable workflow playbooks with YAML frontmatter
3. **Least-privilege security by default.** Every tool declares a capability scope (`read`, `write`, `exec`, `network`, `external`, `memory`) and risk tier (`low`, `medium`, `high`, `critical`). The `PolicyEngine` enforces denylists, glob rules, scope allowlists, risk ceilings, approval hooks, and workspace path containment (`shell_exec` is disabled by default).
4. **Zero-friction plugin architecture.** Apps plug into the free harness using `definePlugin`, `defineTool`, `defineChannel`, `defineRoute`, and `defineJob` without modifying harness internals.
5. **Snappy & inspectable.** Native Node.js 22+ ESM, minimal dependencies (37 packages total, zero web framework bloat), streaming SSE responses, per-session serialized `TurnQueue`, and a live Control UI with real-time event traces.

## Quick Start

```bash
npm install
npm run build
npm test

# Seed a workspace & inspect health
node dist/cli/main.js init
node dist/cli/main.js doctor

# Run a single streaming turn (zero API key required in mock mode!)
node dist/cli/main.js run "list files"
node dist/cli/main.js run "remember: Doom Bot runs on Vercel AI SDK v7"
node dist/cli/main.js run "recall Vercel AI SDK"

# Launch Gateway + embedded Control UI at http://127.0.0.1:4242
node dist/cli/main.js serve
```

To use a live model, copy `.env.example` and export your provider key:

```bash
export DOOM_PROVIDER=openai   # openai | anthropic | google | openai-compatible | mock
export OPENAI_API_KEY=...
```

## Plug In Your Application (30 seconds)

```ts
import { z } from 'zod';
import { createDoomBot, definePlugin, defineRoute, defineTool } from 'doom-bot';

const myApp = definePlugin({
  name: 'my-app',
  version: '1.0.0',
  tools: [
    defineTool({
      name: 'tickets_create',
      description: 'Create a support ticket in My App',
      scope: 'external',
      risk: 'low',
      inputSchema: z.object({ title: z.string() }),
      execute: async ({ title }) => ({ ok: true, id: 42, title }),
    }),
  ],
  skills: [
    {
      name: 'triage-tickets',
      description: 'Triage and create tickets when users report bugs.',
      tags: ['tickets', 'bugs'],
      triggers: ['create ticket', 'file bug'],
      instructions: 'Call `tickets_create` with a concise title.',
    },
  ],
  routes: [
    defineRoute({
      method: 'GET',
      path: '/plugins/my-app/status',
      handler: (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      },
    }),
  ],
});

const bot = createDoomBot({ name: 'Doom Bot' });
await bot.use(myApp);
const gw = await bot.startGateway();
console.log(`Control UI & API live at ${gw.url}`);
```

See the full runnable example at [`examples/notes-app/index.ts`](examples/notes-app/index.ts) (`npm run demo:notes`).

## CLI Commands

| Command | Description |
| --- | --- |
| `doom-bot init` | Seed `SOUL.md`, `AGENTS.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md`, and `skills/` |
| `doom-bot doctor` | Print workspace health, provider config, tools, skills, memory stats, warnings |
| `doom-bot run "<prompt>"` | Stream a single turn to stdout |
| `doom-bot chat` | Interactive streaming terminal chat |
| `doom-bot serve [--port 4242] [--heartbeat]` | Launch HTTP/SSE Gateway + embedded Control UI |
| `doom-bot tools` | List registered tools and policy decisions |
| `doom-bot skills` | List discovered workspace & plugin skills |
| `doom-bot memory [query]` | List or search tiered Markdown memory |

## Gateway API

| Method & Path | Description |
| --- | --- |
| `GET /` | Embedded live Control UI |
| `GET /api/health` | Runtime health, model info, and registry counts |
| `POST /api/chat` | Non-streaming JSON chat turn |
| `POST /api/chat/stream` | Real-time SSE token streaming (`delta`, `done`, `error`) |
| `GET /api/sessions` · `DELETE /api/sessions/:id` | List or clear sessions |
| `GET /api/tools` · `/api/skills` · `/api/plugins` | Inspect registries |
| `GET /api/memory` · `POST /api/memory` | Search or add memories |
| `GET /api/workspace/:file` · `PUT /api/workspace/:file` | Hot-reload `SOUL.md`, `AGENTS.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md` |
| `GET /api/traces` · `GET /api/traces/stream` | Recent ring-buffer traces or live SSE event stream |

Set `DOOM_GATEWAY_TOKEN` to protect `/api/*` endpoints (excluding `/api/health`) with Bearer auth.

## Branching Workflow

```
main ── (init commit)
 └── development ── integration branch
      ├── feature/core-kernel
      ├── feature/workspace-memory-skills
      ├── feature/policy-and-tools
      ├── feature/aisdk-runtime
      ├── feature/plugin-sdk-and-gateway
      └── feature/cli-ui-and-example-app
```

Every feature branch is built, verified with `tsc` + `node --test`, and merged into `development` using `--no-ff`.

## License

MIT — free to use, embed, and extend in any application.
