/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `.gitattributes` rule inspection, subfolder override scanning, and
 * `git check-attr` verification helpers for `ifc-lite git-setup`.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

export interface ParsedIfcDiffAttr {
  readonly effectiveDriver: string | null;
  readonly conflictingLine: string | null;
  /** True when the final non-blank, non-comment line is already `*.ifc diff=ifc`. */
  readonly lastNonCommentIsIfcRule: boolean;
  /** True when any later rule (even a non-`.ifc` glob such as `models/** -diff`) sets diff/binary after `*.ifc diff=ifc`. */
  readonly hasLaterOtherDiffRule: boolean;
}

export interface SubfolderAttrConflict {
  readonly relPath: string;
  readonly conflictingLine: string;
}

/** Inspect a `.gitattributes` file's effective diff rule for `*.ifc` (including narrower `.ifc` globs). */
export function inspectIfcAttributesRule(content: string): ParsedIfcDiffAttr {
  let effectiveDriver: string | null = null;
  let conflictingLine: string | null = null;
  let lastNonCommentLine = '';
  let hasLaterOtherDiffRule = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    lastNonCommentLine = line;
    const tokens = line.split(/\s+/);
    const pattern = tokens[0];
    const isWildcardIfc = pattern === '*.ifc' || pattern === '*';
    const targetsIfc = isWildcardIfc || /(?:^|\/|\*)\.ifc$/i.test(pattern) || /\*\.\[iI\]\[fF\]\[cC\]/.test(pattern);
    for (const attr of tokens.slice(1)) {
      const isOtherDiff =
        attr === 'diff' || attr === '-diff' || attr === '!diff' || attr === 'binary' || (attr.startsWith('diff=') && attr !== 'diff=ifc');
      if (targetsIfc) {
        if (attr === 'diff' || attr === '-diff' || attr === '!diff' || attr === 'binary') {
          if (isWildcardIfc) effectiveDriver = attr;
          conflictingLine = line;
        } else if (attr.startsWith('diff=')) {
          const driver = attr.slice('diff='.length);
          if (isWildcardIfc) effectiveDriver = driver;
          if (driver !== 'ifc') {
            conflictingLine = line;
          } else if (pattern === '*.ifc') {
            conflictingLine = null;
            hasLaterOtherDiffRule = false;
          }
        }
      } else if (isOtherDiff && effectiveDriver === 'ifc') {
        hasLaterOtherDiffRule = true;
      }
    }
  }
  return {
    effectiveDriver,
    conflictingLine,
    lastNonCommentIsIfcRule: /^\*\.ifc\s+diff=ifc$/.test(lastNonCommentLine),
    hasLaterOtherDiffRule,
  };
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

export interface ExistingDiffAttrScan {
  readonly conflicts: readonly ExistingDiffAttrConflict[];
  readonly warning?: string;
}

const MAX_GIT_ATTR_BUFFER = 64 * 1024 * 1024;

/**
 * Ask Git directly (`git check-attr -z --stdin diff`) for `sample.ifc` and all
 * tracked `.ifc` paths (using `git ls-files -z` so non-ASCII paths such as
 * umlauts/accents are never octal-quoted and there is no 200-file cap).
 */
export function findExistingGitDiffAttrConflicts(repoRoot: string): ExistingDiffAttrScan {
  const candidates = new Set<string>(['sample.ifc']);
  const warnings: string[] = [];
  try {
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: MAX_GIT_ATTR_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const p of tracked.split('\0')) {
      if (p !== '' && /\.ifc$/i.test(p)) {
        candidates.add(p);
      }
    }
  } catch (error) {
    warnings.push(
      `Could not list tracked .ifc files via git ls-files -z (${(error as Error).message.trim()}); checked sample.ifc only.`,
    );
  }

  const paths = [...candidates];
  try {
    const out = execFileSync('git', ['check-attr', '-z', '--stdin', 'diff'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input: `${paths.join('\0')}\0`,
      maxBuffer: MAX_GIT_ATTR_BUFFER,
      stdio: ['pipe', 'pipe', 'pipe'],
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
    return { conflicts, ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}) };
  } catch (error) {
    warnings.push(
      `Could not verify existing Git diff attributes via git check-attr (${(error as Error).message.trim()}).`,
    );
    return { conflicts: [], warning: warnings.join(' ') };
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

export type GlobalAttributesSource = 'global' | 'system' | 'xdg-default';

/**
 * Resolve the user's global Git attributes file without mutating `core.attributesfile`:
 * checks `--global --includes` first, then `--system --includes`, and falls back to
 * Git's native default (`$XDG_CONFIG_HOME/git/attributes` or `~/.config/git/attributes`).
 */
export function resolveGlobalAttributesFile(
  cwd: string,
): { readonly path: string; readonly source: GlobalAttributesSource } {
  for (const scope of ['global', 'system'] as const) {
    try {
      const configured = execFileSync(
        'git',
        ['config', `--${scope}`, '--includes', '--path', '--get', 'core.attributesfile'],
        {
          cwd,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ).trim();
      if (configured !== '') return { path: configured, source: scope };
    } catch {
      // swallow-ok: git config --get exits 1 when core.attributesfile is unset in this scope
    }
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const baseDir = xdg && xdg.length > 0 ? xdg : join(homedir(), '.config');
  return { path: join(baseDir, 'git', 'attributes'), source: 'xdg-default' };
}
