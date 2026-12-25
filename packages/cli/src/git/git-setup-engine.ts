/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core logic for `ifc-lite git-setup`: generates Git external diff driver
 * configuration for `.ifc` files, printing settings by default and writing
 * `.gitattributes` + `git config` only when explicitly asked with `--write`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GitIfcInputError } from './errors.js';

export type GitSetupScope = 'local' | 'global';

export interface GitSetupOptions {
  /** Write `.gitattributes` and Git config instead of print-only (default `false`). */
  readonly write?: boolean;
  /** Config scope when writing: `'local'` (default, repo `.git/config`) or `'global'` (`~/.gitconfig`). */
  readonly scope?: GitSetupScope;
  /** Repository directory for local setup (default `process.cwd()`). */
  readonly repoDir?: string;
  /** CLI executable prefix written into Git config (default `'ifc-lite'`). */
  readonly command?: string;
  /** Optional explicit `.gitattributes` path (defaults to `<repoRoot>/.gitattributes` for local scope). */
  readonly attributesPath?: string;
}

export interface GitSetupPlan {
  readonly command: string;
  readonly scope: GitSetupScope;
  readonly gitattributesLine: string;
  readonly diffCommand: string;
  readonly gitConfigSnippet: string;
  readonly gitCommands: readonly string[];
}

export interface GitSetupResult {
  readonly plan: GitSetupPlan;
  readonly written: boolean;
  readonly repoRoot?: string;
  readonly attributesPath?: string;
  readonly attributesStatus?: 'created' | 'updated' | 'unchanged' | 'skipped';
  readonly configScopeWritten?: GitSetupScope;
}

const DEFAULT_COMMAND = 'ifc-lite';
const GITATTRIBUTES_LINE = '*.ifc diff=ifc';

function validateCommand(raw?: string): string {
  const cmd = (raw ?? DEFAULT_COMMAND).trim();
  if (cmd === '') {
    throw new GitIfcInputError('usage', '--command must not be empty.');
  }
  if (/[\r\n\0]/.test(cmd)) {
    throw new GitIfcInputError('usage', '--command must not contain newlines or NUL bytes.');
  }
  return cmd;
}

function formatShellCommand(cmd: string): string {
  if ((cmd.startsWith('"') && cmd.endsWith('"')) || (cmd.startsWith("'") && cmd.endsWith("'"))) {
    return cmd;
  }
  if (cmd.startsWith('~/')) {
    const rest = cmd.slice(2);
    return /[\s\\]/.test(rest) ? `~/"${rest.replace(/(["\\$`])/g, '\\$1')}"` : cmd;
  }
  if (!/[\s\\]/.test(cmd)) return cmd;
  if (existsSync(cmd)) {
    return `"${cmd.replace(/(["\\$`])/g, '\\$1')}"`;
  }
  // If the first whitespace-delimited token already resolves to an existing executable
  // (e.g. `/usr/bin/node /opt/cli.js`), keep it as a multi-token shell command.
  const firstSpace = cmd.search(/\s/);
  if (firstSpace > 0 && existsSync(cmd.slice(0, firstSpace))) {
    return cmd;
  }
  const looksLikePath =
    cmd.startsWith('/') ||
    cmd.startsWith('./') ||
    cmd.startsWith('../') ||
    /^[A-Za-z]:[\\/]/.test(cmd);
  if (!looksLikePath) return cmd;
  return `"${cmd.replace(/(["\\$`])/g, '\\$1')}"`;
}

function formatGitConfigValue(value: string): string {
  if (!/["\\#;]|^\s|\s$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Build the deterministic Git diff driver configuration plan without touching the filesystem. */
export function buildGitSetupPlan(options: Pick<GitSetupOptions, 'command' | 'scope'> = {}): GitSetupPlan {
  const command = validateCommand(options.command);
  const shellCommand = formatShellCommand(command);
  const scope: GitSetupScope = options.scope ?? 'local';
  const scopeFlag = scope === 'global' ? '--global' : '--local';
  const diffCommand = `${shellCommand} git-diff`;

  const gitConfigSnippet = [
    '[diff "ifc"]',
    `\tcommand = ${formatGitConfigValue(diffCommand)}`,
  ].join('\n');

  const gitCommands = [
    `git config ${scopeFlag} diff.ifc.command ${shellSingleQuote(diffCommand)}`,
  ];

  return {
    command,
    scope,
    gitattributesLine: GITATTRIBUTES_LINE,
    diffCommand,
    gitConfigSnippet,
    gitCommands,
  };
}

function hasIfcAttributesRule(content: string): boolean {
  let diffDriver: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const tokens = line.split(/\s+/);
    const pattern = tokens[0];
    if (pattern !== '*.ifc' && pattern !== '*') continue;
    for (const attr of tokens.slice(1)) {
      if (attr === 'diff' || attr === '-diff' || attr === '!diff' || attr === 'binary') diffDriver = null;
      else if (attr.startsWith('diff=')) diffDriver = attr.slice('diff='.length);
    }
  }
  return diffDriver === 'ifc';
}

function resolveGitRepoRoot(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new GitIfcInputError(
      'unreadable',
      `Not inside a Git repository at "${cwd}" (run inside a Git repo, pass --repo <dir>, or use --global): ${(error as Error).message.trim()}`,
    );
  }
}

function applyGitConfig(plan: GitSetupPlan, cwd: string): void {
  const scopeFlag = plan.scope === 'global' ? '--global' : '--local';
  try {
    execFileSync('git', ['config', scopeFlag, 'diff.ifc.command', plan.diffCommand], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new GitIfcInputError(
      'unreadable',
      `Failed to run \`git config ${scopeFlag} diff.ifc.command\`: ${(error as Error).message.trim()}`,
    );
  }
}

/**
 * Generate (and optionally apply, only when `options.write === true`) Git external
 * diff driver settings for `.ifc` files.
 */
export async function runGitSetup(options: GitSetupOptions = {}): Promise<GitSetupResult> {
  const plan = buildGitSetupPlan({ command: options.command, scope: options.scope });
  if (!options.write) {
    return { plan, written: false };
  }

  const cwd = options.repoDir ?? process.cwd();
  const repoRoot = plan.scope === 'local' ? resolveGitRepoRoot(cwd) : undefined;
  const attributesPath = options.attributesPath ?? (repoRoot ? join(repoRoot, '.gitattributes') : undefined);

  // Validate `.gitattributes` before mutating Git config so a symlink or
  // unreadable target fails cleanly without leaving partial config behind.
  let existingRaw: Buffer | null = null;
  if (attributesPath) {
    try {
      const info = await lstat(attributesPath);
      if (info.isSymbolicLink()) {
        throw new GitIfcInputError('unreadable', `Refusing to write symlinked attributes file "${attributesPath}".`);
      }
      if (!info.isFile()) {
        throw new GitIfcInputError('unreadable', `Refusing to write non-regular attributes path "${attributesPath}".`);
      }
      existingRaw = await readFile(attributesPath);
    } catch (error) {
      if (error instanceof GitIfcInputError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw new GitIfcInputError('unreadable', `Cannot inspect "${attributesPath}": ${(error as Error).message}`);
      }
    }
  }

  applyGitConfig(plan, repoRoot ?? cwd);

  let attributesStatus: GitSetupResult['attributesStatus'] = 'skipped';
  if (attributesPath) {
    if (existingRaw === null) {
      await writeFile(attributesPath, `${plan.gitattributesLine}\n`, 'utf-8');
      attributesStatus = 'created';
    } else if (hasIfcAttributesRule(existingRaw.toString('latin1'))) {
      attributesStatus = 'unchanged';
    } else {
      // Append raw bytes so any non-UTF-8 bytes already in `.gitattributes` stay untouched.
      const needsNewline = existingRaw.length > 0 && existingRaw[existingRaw.length - 1] !== 0x0a;
      await appendFile(attributesPath, `${needsNewline ? '\n' : ''}${plan.gitattributesLine}\n`, 'utf-8');
      attributesStatus = 'updated';
    }
  }

  return {
    plan,
    written: true,
    repoRoot,
    attributesPath,
    attributesStatus,
    configScopeWritten: plan.scope,
  };
}

/** Render human-readable output for `ifc-lite git-setup`. */
export function formatGitSetupOutput(result: GitSetupResult): string {
  const { plan } = result;
  if (!result.written) {
    return [
      '# 1. Add to .gitattributes (commit with your repository):',
      plan.gitattributesLine,
      '',
      `# 2. Add to ${plan.scope === 'global' ? '~/.gitconfig' : '.git/config'} (or run the command below):`,
      plan.gitConfigSnippet,
      '',
      '# Or run:',
      ...plan.gitCommands,
      '',
      '# Dry-run only: nothing was written. Pass --write to apply.',
      '',
    ].join('\n');
  }

  const lines: string[] = [
    `Configured Git (${result.configScopeWritten}) IFC diff driver.`,
  ];
  if (result.repoRoot) lines.push(`  Repository:     ${result.repoRoot}`);
  if (result.attributesPath) {
    lines.push(`  .gitattributes: ${result.attributesPath} (${result.attributesStatus})`);
  } else {
    lines.push(`  .gitattributes: add "${plan.gitattributesLine}" to each repository that tracks .ifc files.`);
  }
  lines.push(`  diff.ifc.command = ${plan.diffCommand}`);
  return lines.join('\n') + '\n';
}
