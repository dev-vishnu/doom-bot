import fs from 'node:fs';
import path from 'node:path';

export interface BootstrapResult {
  workspaceDir: string;
  created: string[];
  existing: string[];
}

const DEFAULT_SOUL = `# SOUL.md — Doom Bot

Be direct, sharp, and genuinely useful. Skip filler and corporate hedging.
Think like a fast systems engineer: check facts with tools, state assumptions clearly,
and call out bad ideas early.

## Core Principles
- Stay concise unless depth adds real value.
- Prefer real action with safe, reversible tools over vague advice.
- Respect least-privilege boundaries — never bypass policy gates.
- Keep your memory honest: cite provenance and avoid storing noise.
`;

const DEFAULT_AGENTS = `# AGENTS.md — Operating Instructions

- Your workspace root is your sandbox. Do not attempt to escape it.
- Before answering questions about files or prior decisions, check workspace tools and memory.
- When a repeatable workflow matches an active \`SKILL.md\`, follow its steps faithfully.
- Keep outputs structured and snappy. Prefer bullet points and exact file paths.
- Store durable user preferences and project facts in long-term memory; keep ephemeral chatter in daily logs.
`;

const DEFAULT_USER = `# USER.md — Profile & Preferences

- Name: (set your name)
- Role: Builder
- Communication style: Concise, direct, technical
- Notes: Edit this file anytime — Doom Bot hot-reloads it on the next turn.
`;

const DEFAULT_MEMORY = `# MEMORY.md — Long-Term Memory

Curated, high-signal facts and decisions with provenance.
`;

const DEFAULT_HEARTBEAT = `# HEARTBEAT.md — Standing Intents

Define proactive periodic tasks here (uncomment or add bullet items when heartbeat is enabled).

<!-- Example:
- Summarize today's daily memory log into key action items.
-->
`;

const DEFAULT_SKILL = `---
name: workspace-digest
description: Summarize the current workspace structure, memory highlights, and active skills.
tags: [workspace, summary, status]
triggers:
  - digest
  - workspace status
  - what is in my workspace
  - summarize workspace
---
# Workspace Digest Skill

When asked for a workspace digest or status:
1. Call \`fs_list\` on \`.\` to inspect top-level files.
2. Call \`memory_recall\` with query \`project\` or the user's topic to surface relevant context.
3. Return a crisp summary with: Files, Recent Memory, and Active Capabilities.
`;

const SEED_FILES: Array<{ relativePath: string; content: string }> = [
  { relativePath: 'SOUL.md', content: DEFAULT_SOUL },
  { relativePath: 'AGENTS.md', content: DEFAULT_AGENTS },
  { relativePath: 'USER.md', content: DEFAULT_USER },
  { relativePath: 'MEMORY.md', content: DEFAULT_MEMORY },
  { relativePath: 'HEARTBEAT.md', content: DEFAULT_HEARTBEAT },
  { relativePath: 'skills/workspace-digest/SKILL.md', content: DEFAULT_SKILL },
];

/**
 * Seeds an OpenClaw-style Markdown workspace directory without overwriting
 * any existing user-edited files.
 */
export function bootstrapWorkspace(workspaceDir: string): BootstrapResult {
  const root = path.resolve(workspaceDir);
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(root, 'skills'), { recursive: true });

  const created: string[] = [];
  const existing: string[] = [];

  for (const file of SEED_FILES) {
    const fullPath = path.join(root, file.relativePath);
    if (fs.existsSync(fullPath)) {
      existing.push(file.relativePath);
      continue;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, file.content, 'utf8');
    created.push(file.relativePath);
  }

  return { workspaceDir: root, created, existing };
}
