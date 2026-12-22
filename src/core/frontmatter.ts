export interface ParsedMarkdown<TData = Record<string, unknown>> {
  data: TData;
  body: string;
}

/**
 * Lightweight, zero-dependency YAML frontmatter parser tailored for OpenClaw
 * Markdown files (SKILL.md, SOUL.md, etc.). Supports strings, booleans,
 * numbers, inline arrays `[a, b]`, and bullet lists `- item`.
 */
export function parseFrontmatter<TData = Record<string, unknown>>(raw: string): ParsedMarkdown<TData> {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {} as TData, body: normalized.trim() };
  }

  const endIndex = normalized.indexOf('\n---', 4);
  if (endIndex === -1) {
    return { data: {} as TData, body: normalized.trim() };
  }

  const header = normalized.slice(4, endIndex);
  let rest = normalized.slice(endIndex + 4);
  if (rest.startsWith('\n')) rest = rest.slice(1);

  const data: Record<string, unknown> = {};
  const lines = header.split('\n');
  let activeArrayKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;

    const bulletMatch = line.match(/^\s*-\s+(.*)$/);
    if (bulletMatch && activeArrayKey) {
      const current = data[activeArrayKey];
      if (Array.isArray(current)) {
        current.push(parseScalar(bulletMatch[1] ?? ''));
      }
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) {
      activeArrayKey = null;
      continue;
    }

    const key = kvMatch[1]!;
    const rawValue = (kvMatch[2] ?? '').trim();

    if (rawValue === '') {
      data[key] = [];
      activeArrayKey = key;
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      const inner = rawValue.slice(1, -1).trim();
      data[key] = inner ? inner.split(',').map((item) => parseScalar(item.trim())) : [];
      activeArrayKey = null;
    } else {
      data[key] = parseScalar(rawValue);
      activeArrayKey = null;
    }
  }

  return { data: data as TData, body: rest.trim() };
}

function parseScalar(input: string): string | number | boolean {
  const trimmed = input.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}
