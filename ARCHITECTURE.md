# Architecture

Doom Bot follows the layered hub-and-spoke OpenClaw ideology, designed for low latency and strict separation of concerns:

```
External Surfaces (CLI, Web Control UI, Slack/Discord/App Channels, REST/SSE Clients)
        │
        ▼
┌───────────────────────────────────────────────────────────────────┐
│ Gateway Control Plane (src/gateway/)                              │
│  - HTTP REST + SSE streaming endpoints                            │
│  - Plugin custom route mounting                                   │
│  - Embedded Control UI (chat + trace + workspace inspector)       │
└─────────────────────────┬─────────────────────────────────────────┘
                          │
                          ▼
┌───────────────────────────────────────────────────────────────────┐
│ Agent Runtime (src/runtime/)                                      │
│  - Per-session TurnQueue (serialized writes, abort/steering)      │
│  - ContextAssembler (SOUL + AGENTS + USER + SKILLs + MEMORY)      │
│  - SessionStore (in-memory hot cache + append-only JSONL)         │
│  - DoomAgent loop powered by Vercel AI SDK 7 (streamText/isStep)  │
└───────┬──────────────────────────┬────────────────────────────────┘
        │                          │
        ▼                          ▼
┌──────────────────────┐  ┌─────────────────────────────────────────┐
│ Workspace & Memory   │  │ Policy Engine & Tool Registry           │
│ (src/workspace/)     │  │ (src/policy/, src/tools/)               │
│  - mtime-cached MD   │  │  - Risk tiers & capability scopes       │
│  - Provenance memory │  │  - Workspace path traversal guard       │
│  - SKILL.md loader   │  │  - Allow/deny rules & approval callback │
└──────────────────────┘  └────────────────────┬────────────────────┘
                                               │
                                               ▼
                          ┌─────────────────────────────────────────┐
                          │ Plugin SDK & Scheduler                  │
                          │ (src/sdk/, src/scheduler/)              │
                          │  - definePlugin / Tool / Channel / Route│
                          │  - Proactive Heartbeat / interval jobs  │
                          └─────────────────────────────────────────┘
```

## Event Bus & Observability

Every lifecycle phase emits a structured event onto the in-process `EventBus` (with a bounded ring buffer for instant UI inspection):

- `turn.start` / `turn.end` / `turn.error`
- `context.built`
- `policy.decision`
- `tool.call` / `tool.result`
- `memory.write` / `memory.flush`
- `plugin.loaded` / `plugin.unloaded`
- `heartbeat.tick` / `heartbeat.job`
- `session.compacted`
