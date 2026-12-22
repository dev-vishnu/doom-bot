import path from 'node:path';
import { PathEscapeError } from './errors.js';

/**
 * Resolves a user- or model-supplied path relative to the agent workspace root
 * and rejects traversal attempts (e.g. `../../etc/passwd`) unless explicitly allowed.
 */
export function resolveWorkspacePath(
  workspaceDir: string,
  targetPath: string,
  allowEscape = false,
): string {
  const root = path.resolve(workspaceDir);
  const resolved = path.resolve(root, targetPath);

  if (allowEscape) {
    return resolved;
  }

  const relative = path.relative(root, resolved);
  const escapes = relative.startsWith('..') || path.isAbsolute(relative);
  if (escapes) {
    throw new PathEscapeError(targetPath, root);
  }

  return resolved;
}

export function isPathInsideWorkspace(workspaceDir: string, targetPath: string): boolean {
  try {
    resolveWorkspacePath(workspaceDir, targetPath, false);
    return true;
  } catch {
    return false;
  }
}
