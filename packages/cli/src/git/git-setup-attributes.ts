/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `.gitattributes` rule inspection, subfolder override scanning, and
 * `git check-attr` verification helpers for `ifc-lite git-setup`.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface ParsedIfcDiffAttr {
  readonly effectiveDriver: string | null;
  readonly conflictingLine: string | null;
}

export interface SubfolderAttrConflict {
  readonly relPath: string;
  readonly conflictingLine: string;
}

/** Inspect a `.gitattributes` file's effective diff rule for `*.ifc`. */
export function inspectIfcAttributesRule(content: string): ParsedIfcDiffAttr {
  let effectiveDriver: string | null = null;
  let conflictingLine: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const tokens = line.split(/\s+/);
    const pattern = tokens[0];
    if (pattern !== '*.ifc' && pattern !== '*') continue;
    for (const attr of tokens.slice(1)) {
      if (attr === 'diff' || attr === '-diff' || attr === '!diff' || attr === 'binary') {
        effectiveDriver = attr;
        conflictingLine = line;
      } else if (attr.startsWith('diff=')) {
        const driver = attr.slice('diff='.length);
        effectiveDriver = driver;
        conflictingLine = driver === 'ifc' ? null : line;
      }
    }
  }
  return { effectiveDriver, conflictingLine };
}

/** Scan repository subdirectories for nested `.gitattributes` rules overriding `*.ifc` diff. */
export function scanSubfolderGitattributes(repoRoot: string): SubfolderAttrConflict[] {
  const hits: SubfolderAttrConflict[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: repoRoot, depth: 0 }];
  let visitedDirs = 0;
  while (stack.length > 0 && visitedDirs < 2000) {
    const { dir, depth } = stack.pop()!;
    visitedDirs += 1;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // swallow-ok: skip unreadable subdirectories during advisory .gitattributes scan
      continue;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory() && depth < 10) {
        stack.push({ dir: fullPath, depth: depth + 1 });
      } else if (depth > 0 && entry.isFile() && entry.name === '.gitattributes') {
        try {
          const text = readFileSync(fullPath, 'latin1');
          const parsed = inspectIfcAttributesRule(text);
          if (parsed.conflictingLine) {
            hits.push({
              relPath: relative(repoRoot, fullPath).replace(/\\/g, '/'),
              conflictingLine: parsed.conflictingLine,
            });
          }
        } catch {
          // swallow-ok: skip unreadable nested .gitattributes
        }
      }
    }
  }
  return hits.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export interface ExistingDiffAttrConflict {
  readonly path: string;
  readonly attr: string;
}

/**
 * Ask Git directly (`git check-attr diff`) for `sample.ifc` and all tracked
 * `.ifc` paths so path globs, recursive globs, case-insensitive patterns,
 * attribute macros, and nested `.gitattributes` files are caught using Git's
 * own attribute engine.
 */
export function findExistingGitDiffAttrConflicts(repoRoot: string): ExistingDiffAttrConflict[] {
  const candidates = new Set<string>(['sample.ifc']);
  try {
    const tracked = execFileSync('git', ['ls-files'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const line of tracked.split(/\r?\n/)) {
      const p = line.trim();
      if (p && /\.ifc$/i.test(p)) {
        candidates.add(p);
        if (candidates.size >= 200) break;
      }
    }
  } catch {
    // swallow-ok: empty or fresh repos still check sample.ifc
  }

  const paths = [...candidates];
  try {
    const out = execFileSync('git', ['check-attr', '-z', 'diff', '--', ...paths], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parts = out.split('\0');
    const conflicts: ExistingDiffAttrConflict[] = [];
    for (let i = 0; i + 2 < parts.length; i += 3) {
      const filePath = parts[i];
      const attrValue = parts[i + 2];
      if (attrValue !== 'unspecified' && attrValue !== 'ifc') {
        conflicts.push({ path: filePath, attr: attrValue });
      }
    }
    return conflicts;
  } catch {
    // swallow-ok: git check-attr failure falls back to file-level inspection
    return [];
  }
}

/** Query Git's effective `diff` attribute for `samplePath` inside `repoRoot`. */
export function checkGitDiffAttr(repoRoot: string, samplePath: string): string | null {
  try {
    const out = execFileSync('git', ['check-attr', 'diff', '--', samplePath], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const idx = out.lastIndexOf(': ');
    return idx >= 0 ? out.slice(idx + 2).trim() : out;
  } catch {
    // swallow-ok: git check-attr confirmation is best-effort
    return null;
  }
}
