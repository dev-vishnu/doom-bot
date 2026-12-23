# Doom Bot

**A snappy, pluggable, OpenClaw-inspired autonomous AI agent harness powered by Vercel AI SDK v7 and Node.js 22 native SQLite FTS5.**

Doom Bot gives you the entire modern agent operating system for free — autonomous sub-agent spawning & parallel fan-out, DAG goal planning with verification & retries, MCP client bridge, SQLite FTS5 hybrid memory, **AES-256-GCM encrypted API Key Vault**, lifecycle hooks, chat channel adapters (Webhook/Slack/Discord/Telegram), Markdown identity (`SOUL.md`, `AGENTS.md`, `USER.md`, `MEMORY.md`, `SKILL.md`), and a live Control UI ready to deploy on **Vercel** or run locally.

## Key Capabilities

- **Autonomous Sub-Agent Spawning (`SubAgentManager`)**: Synchronous delegation (`subagent_spawn`), parallel divide-and-conquer (`subagent_fanout`), async background workers (`subagent_background`), status/list/kill controls, strict **max-depth guard**, concurrency caps, and **policy narrowing** (children can never escalate privileges).
- **Autonomous Goal Loop & Task DAG (`AutonomousRunner` + `TaskStore`)**: Persistent `tasks.json` DAG, wave-based parallel execution, verification checks, feedback-injected retries, and automatic summary persistence into long-term `MEMORY.md`.
- **MCP Client Bridge (`createMcpPlugin`)**: Zero-dependency JSON-RPC 2.0 client supporting both **HTTP** and local **stdio** MCP servers, mounting external tools under least-privilege `PolicyEngine` control.
- **Modern Hybrid DB (`DoomDatabase` via `node:sqlite`)**:
  - **SQLite FTS5 (BM25)** full-text search + optional **vector cosine similarity** fused with **Reciprocal Rank Fusion (RRF)**, synced alongside human-readable Markdown memory files.
  - **Encrypted API Key Vault**: AES-256-GCM authenticated encryption with random 96-bit IVs and masked display hints (`sk-a…9x4z`). Plaintext keys are never written to SQLite or returned by HTTP APIs.
  - **Personality Doc Snapshots**: `SOUL.md`, `AGENTS.md`, `USER.md`, and `HEARTBEAT.md` stay hot-reloaded in Markdown and synced to SQLite.
- **Lifecycle Hooks (`HookRegistry`)**: Interceptable `beforeTurn`, `afterTurn`, and `beforeToolCall` middleware for prompt rewriting, secret redaction, custom guardrails, and auditing.
- **Channel Adapters**: Zero-dependency plugins for HMAC-SHA256 signed **Webhooks**, **Slack**, **Discord**, and **Telegram**.
- **Vercel AI SDK v7 (`ai`)**: Instant SSE token streaming across OpenAI, Anthropic, Google Gemini, OpenAI-compatible local models (Ollama/vLLM/OpenRouter), injected models, or the zero-key offline `mock` driver.
- **Zero-CDN Embedded Control UI**: Streaming console, **API Vault**, **Sub-Agents**, **Goals**, **Memory**, **Soul/MD** hot-editor, **Traces**, and **Plugins** inspector.

## Quick Start

```bash
npm install
npm run build
npm test

# Seed workspace & inspect diagnostics
node dist/cli/main.js init
node dist/cli/main.js doctor

# Launch Gateway + Control UI (with API Key Vault) at http://127.0.0.1:4242
node dist/cli/main.js serve
```

## Deploy to Vercel

1. Import **`dev-vishnu/doom-bot`** at [vercel.com/new](https://vercel.com/new).
2. Add environment variables:
   - `DOOM_ENCRYPTION_KEY` — generate with `openssl rand -hex 32` (for AES-256-GCM vault stability & signed session cookies across cold starts).
   - `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` — optional, enables Google sign-in and per-user isolated keys, memories, persona docs, and sessions.
   - `GOOGLE_REDIRECT_URI` — optional override (defaults to `https://<host>/api/auth/google/callback`).
   - Optional: `DOOM_GATEWAY_TOKEN` to lock `/api/*` behind Bearer auth.
3. In Google Cloud Console → **Credentials → OAuth 2.0 Client ID**, add Authorized redirect URI:
   - `https://<your-domain>/api/auth/google/callback` (and `http://127.0.0.1:4242/api/auth/google/callback` for local dev).
4. Click **Deploy** — Vercel will automatically redeploy on every merge to `main` and preview every PR.

`vercel.json` routes all requests through [`api/index.ts`](api/index.ts), which reuses the exact same `createGatewayHandler` + `renderControlUi` as the standalone server.

### Multi-User, Multi-Session & Offline Support

- **Per-User Encryption**: Each signed-in Google account gets a cryptographically derived AES-256-GCM key (`HMAC-SHA256(masterKey, userId)`) isolating API keys, encrypted `X-Doom-Key-Envelope` tokens, SQLite FTS5 memories, persona docs, and chat sessions.
- **Multi-Session Chat**: Switch between saved conversations or start a new one from the session dropdown; transcripts persist in SQLite and are cached locally per account.
- **Offline PWA**: Serves `/manifest.webmanifest` and a network-first Service Worker (`/sw.js`, never caches `/api/*`). Prompts sent while offline queue in a per-user local outbox and auto-sync when reconnected.

> **Serverless Persistence Note:** On Vercel, SQLite & Markdown files use `/tmp/doom-workspace` (ephemeral across cold starts). For durable cross-device cloud persistence of encrypted API keys, memories, and sessions, back `DoomDatabase` with a hosted database (e.g., Turso/libSQL or Vercel Postgres/Neon) — local/VPS/Docker deployments persist directly to `workspace/doom.db` and `workspace/*.md`.

## CLI Commands

| Command | Description |
| --- | --- |
| `doom-bot init` | Seed `SOUL.md`, `AGENTS.md`, `USER.md`, `MEMORY.md`, `HEARTBEAT.md`, `skills/` |
| `doom-bot doctor` | Inspect workspace, provider, tools, skills, memory, and security warnings |
| `doom-bot run "<prompt>"` | Stream a single turn to stdout |
| `doom-bot chat` | Interactive streaming terminal chat |
| `doom-bot serve [--port 4242] [--heartbeat]` | Launch HTTP/SSE Gateway + embedded Control UI |
| `doom-bot goal "<objective>"` | Execute an autonomous goal loop with verification & retries |
| `doom-bot tasks` | List persistent task DAG items |
| `doom-bot keys` | List masked API keys stored in the AES-256-GCM vault |
| `doom-bot tools` / `skills` / `memory [q]` | Inspect registries and search SQLite FTS5 memory |

## Branching Workflow

```
main ── (init commit)
 └── development ── integration branch (PR → main)
      ├── feature/core-kernel
      ├── feature/workspace-memory-skills
      ├── feature/policy-and-tools
      ├── feature/aisdk-runtime
      ├── feature/plugin-sdk-and-gateway
      ├── feature/cli-ui-and-example-app
      ├── feature/subagents-and-orchestration
      ├── feature/autonomous-planner-and-goals
      ├── feature/mcp-bridge
      ├── feature/sqlite-db-and-secret-vault
      ├── feature/hooks-and-channels
      └── feature/vault-ui-and-vercel
```

## License

MIT — free to use, embed, and extend in any application.
