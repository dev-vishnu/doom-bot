# Doom Bot

**A snappy, pluggable, OpenClaw-inspired general-purpose AI agent harness powered by the Vercel AI SDK.**

Doom Bot gives you the entire agent operating system for free — identity, tiered Markdown memory, hot-loaded `SKILL.md` workflows, least-privilege tool policy enforcement, streaming runtime loop, background heartbeat scheduler, and a hub-and-spoke HTTP/SSE gateway — so **any application can simply plug in and run.**

## Philosophy (OpenClaw Ideology)

1. **The harness is the OS; the model is swappable intelligence.** Powered by **Vercel AI SDK v7** (`ai`), so switching between OpenAI, Anthropic, Google Gemini, OpenAI-compatible local models (Ollama/vLLM/OpenRouter), or the zero-key built-in `mock` driver is a one-line config change.
2. **Markdown-as-Config.** Agent personality, instructions, user context, long-term memory, proactive heartbeats, and repeatable skills live in human-readable, auditable Markdown files inside your workspace:
   - `SOUL.md` — voice, principles, and personality
   - `AGENTS.md` — operational rules and conventions
   - `USER.md` — local user profile and preferences
   - `MEMORY.md` + `memory/YYYY-MM-DD.md` — curated long-term memory & daily logs with provenance
   - `HEARTBEAT.md` — proactive standing intents run on a schedule
   - `skills/<name>/SKILL.md` — discoverable workflow playbooks with YAML frontmatter
3. **Least-privilege security by default.** Every tool declares a capability scope (`read`, `write`, `exec`, `network`, `external`). The Policy Engine checks allowlists/denylists, workspace path containment, and optional approval hooks before a tool ever runs.
4. **Zero-friction plugin architecture.** Apps plug in through a tiny typed SDK (`definePlugin`, `defineTool`, `defineChannel`, `defineRoute`) — adding custom tools, skills, chat channels, HTTP endpoints, and background jobs without touching harness internals.
5. **Snappy and inspectable.** Native Node.js 22 ESM, zero framework bloat, mtime-cached Markdown loading, non-blocking typed event bus, streaming SSE token output, and real-time trace inspection via the embedded Control UI.

## Quick Start

```bash
npm install
npm run build
npm test
```

## Branching Workflow

- `main` — stable release snapshots
- `development` — active integration branch (all `feature/*` branches merge here)
- `feature/*` — isolated feature branches merged into `development` via `--no-ff`

## License

MIT — free to use, embed, and extend in any application.
