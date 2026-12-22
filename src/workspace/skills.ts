import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '../core/frontmatter.js';
import type { SkillDefinition } from '../core/types.js';

interface SkillFrontmatter {
  name?: string;
  description?: string;
  tags?: string[];
  triggers?: string[];
}

/**
 * Discovers OpenClaw `SKILL.md` playbooks from `workspace/skills/<dir>/SKILL.md`
 * and merges them with plugin-registered skills. Uses mtime caching so discovery
 * adds sub-millisecond overhead.
 */
export class SkillRegistry {
  private readonly skillsDir: string;
  private readonly pluginSkills = new Map<string, SkillDefinition>();
  private readonly fileCache = new Map<string, { mtimeMs: number; skill: SkillDefinition }>();

  constructor(workspaceDir: string) {
    this.skillsDir = path.join(path.resolve(workspaceDir), 'skills');
  }

  register(skill: Omit<SkillDefinition, 'sourcePath'> & { sourcePath?: string }): void {
    this.pluginSkills.set(skill.name, {
      ...skill,
      triggers: skill.triggers ?? [],
      tags: skill.tags ?? [],
      sourcePath: skill.sourcePath ?? `plugin:${skill.plugin ?? 'inline'}`,
    });
  }

  unregisterByPlugin(pluginName: string): void {
    for (const [name, skill] of this.pluginSkills.entries()) {
      if (skill.plugin === pluginName) {
        this.pluginSkills.delete(name);
      }
    }
  }

  list(): SkillDefinition[] {
    const discovered = this.loadFromDisk();
    const merged = new Map<string, SkillDefinition>();
    for (const skill of discovered) {
      merged.set(skill.name, skill);
    }
    for (const skill of this.pluginSkills.values()) {
      merged.set(skill.name, skill);
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): SkillDefinition | undefined {
    return this.list().find((s) => s.name === name);
  }

  /**
   * Matches the most relevant skills for a user prompt using explicit triggers,
   * tag overlaps, and description tokens.
   */
  match(prompt: string, maxSkills = 3): SkillDefinition[] {
    const lower = prompt.toLowerCase();
    const promptWords = new Set(lower.split(/[^a-z0-9_]+/).filter((w) => w.length > 2));

    const scored: Array<{ skill: SkillDefinition; score: number }> = [];

    for (const skill of this.list()) {
      let score = 0;

      if (lower.includes(skill.name.toLowerCase())) {
        score += 5;
      }

      for (const trigger of skill.triggers) {
        if (trigger && lower.includes(trigger.toLowerCase())) {
          score += 4;
        }
      }

      for (const tag of skill.tags) {
        if (promptWords.has(tag.toLowerCase())) {
          score += 2;
        }
      }

      const descWords = skill.description.toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 3);
      for (const dw of descWords) {
        if (promptWords.has(dw)) {
          score += 0.5;
        }
      }

      if (score >= 2) {
        scored.push({ skill, score });
      }
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, maxSkills)
      .map((item) => item.skill);
  }

  private loadFromDisk(): SkillDefinition[] {
    if (!fs.existsSync(this.skillsDir)) {
      this.fileCache.clear();
      return [];
    }

    const activePaths = new Set<string>();
    const skills: SkillDefinition[] = [];
    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillPath = path.join(this.skillsDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillPath)) continue;

      activePaths.add(skillPath);
      const stat = fs.statSync(skillPath);
      const cached = this.fileCache.get(skillPath);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        skills.push(cached.skill);
        continue;
      }

      const raw = fs.readFileSync(skillPath, 'utf8');
      const parsed = parseFrontmatter<SkillFrontmatter>(raw);
      const skill: SkillDefinition = {
        name: parsed.data.name ?? entry.name,
        description: parsed.data.description ?? `Skill loaded from ${entry.name}`,
        tags: Array.isArray(parsed.data.tags) ? parsed.data.tags.map(String) : [],
        triggers: Array.isArray(parsed.data.triggers) ? parsed.data.triggers.map(String) : [],
        instructions: parsed.body,
        sourcePath: skillPath,
      };
      this.fileCache.set(skillPath, { mtimeMs: stat.mtimeMs, skill });
      skills.push(skill);
    }

    for (const cachedPath of this.fileCache.keys()) {
      if (!activePaths.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
      }
    }

    return skills;
  }
}
