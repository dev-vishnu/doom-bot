import crypto from 'node:crypto';
import type { IdentityLoader } from '../workspace/identity.js';
import type { MemoryEngine } from '../workspace/memory.js';
import type { SkillRegistry } from '../workspace/skills.js';

export interface AssembledContext {
  /** Byte-for-byte static prefix across turns (maximizes provider KV/prompt cache hits). */
  instructions: string;
  /** Volatile per-turn skills & memory suffix attached to the in-flight user turn. */
  dynamicContext: string;
  /** Short hash of the static prefix for cache-hit observability. */
  prefixHash: string;
  matchedSkills: string[];
  memoryCount: number;
  chars: number;
}

export function hashPrefix(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 12);
}

/**
 * Assembles a cache-prefix-stable prompt split into two layers:
 *   1. Static prefix (`instructions`): SOUL.md -> AGENTS.md -> USER.md
 *      Byte-identical across turns so Gemini/Anthropic/OpenAI prefix caches hit.
 *   2. Volatile suffix (`dynamicContext`): matched SKILL.md playbooks + ranked
 *      MEMORY recalls injected into the in-flight user turn without mutating
 *      the cached system prefix or polluting saved session history.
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

    // 1. Static, byte-stable system prefix
    const staticSections: string[] = [];
    if (id.soul) {
      staticSections.push(`## Identity (SOUL.md)\n${id.soul}`);
    }
    if (id.agents) {
      staticSections.push(`## Operating Rules (AGENTS.md)\n${id.agents}`);
    }
    if (id.user) {
      staticSections.push(`## User Profile (USER.md)\n${id.user}`);
    }

    let instructions = staticSections.join('\n\n---\n\n');
    const staticBudget = Math.floor(this.maxChars * 0.6);
    if (instructions.length > staticBudget) {
      instructions = `${instructions.slice(0, staticBudget - 40)}\n\n[context truncated for budget]`;
    }

    // 2. Volatile per-turn context (never mutates the static prefix)
    const dynamicSections: string[] = [];
    if (matchedSkills.length > 0) {
      const skillText = matchedSkills
        .map((s) => `### Skill: ${s.name}\n${s.instructions}`)
        .join('\n\n');
      dynamicSections.push(`## Active Skills\n${skillText}`);
    }
    if (memories.length > 0) {
      const memText = memories
        .map((m) => `- [${m.entry.tier}|${m.entry.source}] ${m.entry.content}`)
        .join('\n');
      dynamicSections.push(`## Relevant Memory\n${memText}`);
    }

    let dynamicContext = dynamicSections.join('\n\n---\n\n');
    const dynamicBudget = Math.max(0, this.maxChars - instructions.length);
    if (dynamicContext.length > dynamicBudget) {
      dynamicContext = `${dynamicContext.slice(0, Math.max(0, dynamicBudget - 40))}\n\n[context truncated for budget]`;
    }

    return {
      instructions,
      dynamicContext,
      prefixHash: hashPrefix(instructions),
      matchedSkills: matchedSkills.map((s) => s.name),
      memoryCount: memories.length,
      chars: instructions.length + dynamicContext.length,
    };
  }
}
