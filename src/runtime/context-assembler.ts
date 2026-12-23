import type { IdentityLoader } from '../workspace/identity.js';
import type { MemoryEngine } from '../workspace/memory.js';
import type { SkillRegistry } from '../workspace/skills.js';

export interface AssembledContext {
  instructions: string;
  matchedSkills: string[];
  memoryCount: number;
  chars: number;
}

/**
 * Assembles the lean `instructions` prompt for each turn by combining:
 *   1. SOUL.md (personality & voice)
 *   2. AGENTS.md (operating rules)
 *   3. USER.md (user preferences)
 *   4. Matched SKILL.md playbooks
 *   5. Ranked MEMORY.md / daily log recalls
 *
 * Enforces `maxContextChars` to keep latency and token cost low.
 */
export class ContextAssembler {
  private readonly identity: IdentityLoader;
  private readonly memory: MemoryEngine;
  private readonly skills: SkillRegistry;
  private readonly maxChars: number;

  constructor(options: {
    identity: IdentityLoader;
    memory: MemoryEngine;
    skills: SkillRegistry;
    maxChars: number;
  }) {
    this.identity = options.identity;
    this.memory = options.memory;
    this.skills = options.skills;
    this.maxChars = options.maxChars;
  }

  assemble(prompt: string): AssembledContext {
    const id = this.identity.load();
    const matchedSkills = this.skills.match(prompt, 3);
    const memories = this.memory.search(prompt, 6);

    const sections: string[] = [];

    if (id.soul) {
      sections.push(`## Identity (SOUL.md)\n${id.soul}`);
    }
    if (id.agents) {
      sections.push(`## Operating Rules (AGENTS.md)\n${id.agents}`);
    }
    if (id.user) {
      sections.push(`## User Profile (USER.md)\n${id.user}`);
    }

    if (matchedSkills.length > 0) {
      const skillText = matchedSkills
        .map((s) => `### Skill: ${s.name}\n${s.instructions}`)
        .join('\n\n');
      sections.push(`## Active Skills\n${skillText}`);
    }

    if (memories.length > 0) {
      const memText = memories
        .map((m) => `- [${m.entry.tier}|${m.entry.source}] ${m.entry.content}`)
        .join('\n');
      sections.push(`## Relevant Memory\n${memText}`);
    }

    let instructions = sections.join('\n\n---\n\n');
    if (instructions.length > this.maxChars) {
      instructions = `${instructions.slice(0, this.maxChars - 40)}\n\n[context truncated for budget]`;
    }

    return {
      instructions,
      matchedSkills: matchedSkills.map((s) => s.name),
      memoryCount: memories.length,
      chars: instructions.length,
    };
  }
}
