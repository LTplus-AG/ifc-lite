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
import { appendFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { decodeStepBytes, GitIfcInputError } from './errors.js';
import {
  checkGitDiffAttr,
  findExistingGitDiffAttrConflicts,
  inspectIfcAttributesRule,
  resolveGlobalAttributesFile,
  scanSubfolderGitattributes,
  type ParsedIfcDiffAttr,
} from './git-setup-attributes.js';

export type GitSetupScope = 'local' | 'global';

export interface GitSetupOptions {
  /** Write `.gitattributes` and Git config instead of print-only (default `false`). */
  readonly write?: boolean;
  /** Override existing `.gitattributes` rules or `diff.ifc.command` instead of refusing (default `false`). */
  readonly force?: boolean;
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
  readonly verifiedAttr?: string;
  readonly warnings?: readonly string[];
}

const DEFAULT_COMMAND = 'ifc-lite';
const GITATTRIBUTES_LINE = '*.ifc diff=ifc';
const SAFE_SHELL_TOKEN_RE = /^[A-Za-z0-9_./:@+-]+$/;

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

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatShellCommand(cmd: string): string {
  if ((cmd.startsWith('"') && cmd.endsWith('"')) || (cmd.startsWith("'") && cmd.endsWith("'"))) {
    return cmd;
  }
  if (cmd.startsWith('~/')) {
    const rest = cmd.slice(2);
    return SAFE_SHELL_TOKEN_RE.test(rest) ? cmd : `~/${shellSingleQuote(rest)}`;
  }
  if (SAFE_SHELL_TOKEN_RE.test(cmd)) return cmd;
  if (existsSync(cmd)) {
    return shellSingleQuote(cmd);
  }
  // If the first whitespace-delimited token already resolves to an existing executable
  // (e.g. `/usr/bin/node /opt/cli.js`), keep it as a multi-token shell command,
  // quoting the executable itself if it contains shell metacharacters.
  const firstSpace = cmd.search(/\s/);
  if (firstSpace > 0) {
    const firstToken = cmd.slice(0, firstSpace);
    if (existsSync(firstToken)) {
      return SAFE_SHELL_TOKEN_RE.test(firstToken)
        ? cmd
        : `${shellSingleQuote(firstToken)}${cmd.slice(firstSpace)}`;
    }
  }
  const looksLikePath =
    cmd.startsWith('/') ||
    cmd.startsWith('./') ||
    cmd.startsWith('../') ||
    /^[A-Za-z]:[\\/]/.test(cmd);
  if (!looksLikePath) return cmd;
  return shellSingleQuote(cmd);
}

function formatGitConfigValue(value: string): string {
  if (!/["\\#;]|^\s|\s$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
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

function readExistingGitConfig(scope: GitSetupScope, cwd: string): string | null {
  const scopeFlag = scope === 'global' ? '--global' : '--local';
  try {
    const out = execFileSync('git', ['config', scopeFlag, '--get', 'diff.ifc.command'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out.replace(/\r?\n$/, '');
  } catch {
    // swallow-ok: git config --get exits 1 when the key is unset
    return null;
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
  const cwd = options.repoDir ?? process.cwd();
  const globalAttrTarget = plan.scope === 'global' && !options.attributesPath ? resolveGlobalAttributesFile(cwd) : null;
  if (!options.write) {
    const previewAttributesPath = options.attributesPath ?? globalAttrTarget?.path;
    return { plan, written: false, ...(previewAttributesPath ? { attributesPath: previewAttributesPath } : {}) };
  }

  if (globalAttrTarget?.source === 'system') {
    throw new GitIfcInputError(
      'usage',
      `System Git config sets core.attributesfile to "${globalAttrTarget.path}". Refusing to modify a shared system attributes file or override core.attributesfile; add "${plan.gitattributesLine}" there manually or configure a repository .gitattributes.`,
    );
  }

  const repoRoot = plan.scope === 'local' ? resolveGitRepoRoot(cwd) : undefined;
  const attributesPath = options.attributesPath ?? (repoRoot ? join(repoRoot, '.gitattributes') : globalAttrTarget?.path);
  const warnings: string[] = [];

  // Validate `.gitattributes` and check for existing rules/config before mutating
  // anything so a symlink, unreadable target, or conflicting user setting fails cleanly.
  let existingRaw: Buffer | null = null;
  let existingAttr: ParsedIfcDiffAttr = {
    effectiveDriver: null,
    conflictingLine: null,
    lastNonCommentIsIfcRule: false,
    hasLaterOtherDiffRule: false,
  };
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
      existingAttr = inspectIfcAttributesRule(decodeStepBytes(existingRaw).text);
    } catch (error) {
      if (error instanceof GitIfcInputError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw new GitIfcInputError('unreadable', `Cannot inspect "${attributesPath}": ${(error as Error).message}`);
      }
    }
  }

  const existingConfig = readExistingGitConfig(plan.scope, repoRoot ?? cwd);
  const subfolderConflicts = repoRoot ? scanSubfolderGitattributes(repoRoot) : [];
  const checkAttrScan = repoRoot ? findExistingGitDiffAttrConflicts(repoRoot) : { conflicts: [] };
  const checkAttrConflicts = checkAttrScan.conflicts;
  if (checkAttrScan.warning) warnings.push(checkAttrScan.warning);

  if (existingAttr.conflictingLine || checkAttrConflicts.length > 0) {
    const shown = checkAttrConflicts.slice(0, 5).map((c) => `${c.path} (diff=${c.attr})`).join(', ');
    const extra = checkAttrConflicts.length > 5 ? ` (+${checkAttrConflicts.length - 5} more)` : '';
    const attrSummary = `${shown}${extra}`;
    const detail = existingAttr.conflictingLine && checkAttrConflicts.length > 0
      ? `existing rule "${existingAttr.conflictingLine}" in "${attributesPath}" (affecting ${attrSummary})`
      : existingAttr.conflictingLine
        ? `existing rule "${existingAttr.conflictingLine}" in "${attributesPath}"`
        : `existing Git diff attributes: ${attrSummary}`;
    if (!options.force) {
      throw new GitIfcInputError(
        'usage',
        `Refusing to override ${detail}. Re-run with --force to append "${plan.gitattributesLine}".`,
      );
    }
    warnings.push(`Proceeded with --force over ${detail}.`);
  }
  if (existingConfig !== null && existingConfig !== plan.diffCommand) {
    if (!options.force) {
      throw new GitIfcInputError(
        'usage',
        `Refusing to replace existing ${plan.scope} diff.ifc.command ("${existingConfig}"). Re-run with --force to replace it.`,
      );
    }
    warnings.push(`Replaced existing ${plan.scope} diff.ifc.command: "${existingConfig}" -> "${plan.diffCommand}".`);
  }
  if (subfolderConflicts.length > 0) {
    const summary = subfolderConflicts.map((c) => `${c.relPath} (${c.conflictingLine})`).join(', ');
    if (!options.force) {
      throw new GitIfcInputError(
        'usage',
        `Found subfolder .gitattributes overriding *.ifc diff rules: ${summary}. Re-run with --force if you want root setup anyway (subfolder rules will still take precedence inside those directories).`,
      );
    }
    warnings.push(`Subfolder .gitattributes rules still take precedence in their directories: ${summary}.`);
  }

  applyGitConfig(plan, repoRoot ?? cwd);

  let attributesStatus: GitSetupResult['attributesStatus'] = 'skipped';
  if (attributesPath) {
    const canKeepUnchanged =
      existingAttr.effectiveDriver === 'ifc' &&
      existingAttr.conflictingLine === null &&
      (checkAttrConflicts.length === 0 || existingAttr.lastNonCommentIsIfcRule);
    if (existingRaw === null) {
      await mkdir(dirname(attributesPath), { recursive: true });
      await writeFile(attributesPath, `${plan.gitattributesLine}\n`, 'utf-8');
      attributesStatus = 'created';
    } else if (canKeepUnchanged) {
      attributesStatus = 'unchanged';
      if (!repoRoot && existingAttr.hasLaterOtherDiffRule) {
        warnings.push(
          `A later rule in "${attributesPath}" may still turn off IFC diffs; verify with \`git check-attr diff -- <file.ifc>\`.`,
        );
      }
    } else {
      // Append raw bytes so any non-UTF-8 bytes already in `.gitattributes` stay untouched.
      const needsNewline = existingRaw.length > 0 && existingRaw[existingRaw.length - 1] !== 0x0a;
      await appendFile(attributesPath, `${needsNewline ? '\n' : ''}${plan.gitattributesLine}\n`, 'utf-8');
      attributesStatus = 'updated';
    }
  }

  let verifiedAttr: string | undefined;
  if (repoRoot) {
    const checked = checkGitDiffAttr(repoRoot, 'sample.ifc');
    if (checked !== null) {
      verifiedAttr = checked;
      if (checked !== 'ifc') {
        warnings.push(
          `git check-attr diff -- sample.ifc reported "${checked}" instead of "ifc" (a global or info/attributes rule may still take precedence).`,
        );
      }
    }
    const remaining = findExistingGitDiffAttrConflicts(repoRoot).conflicts;
    if (remaining.length > 0) {
      const shown = remaining.slice(0, 5).map((c) => `${c.path} (diff=${c.attr})`).join(', ');
      warnings.push(`Some tracked .ifc files still resolve to a different diff attribute: ${shown}.`);
    }
  }

  return {
    plan,
    written: true,
    repoRoot,
    attributesPath,
    attributesStatus,
    configScopeWritten: plan.scope,
    verifiedAttr,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** Render human-readable output for `ifc-lite git-setup`. */
export function formatGitSetupOutput(result: GitSetupResult): string {
  const { plan } = result;
  if (!result.written) {
    const attrHeader = plan.scope === 'global'
      ? `# 1. Add to ${result.attributesPath ?? '~/.config/git/attributes'} (global Git attributes):`
      : '# 1. Add to .gitattributes (commit with your repository):';
    return [
      attrHeader,
      plan.gitattributesLine,
      '',
      `# 2. Add to ${plan.scope === 'global' ? '~/.gitconfig' : '.git/config'} (or run the command below):`,
      plan.gitConfigSnippet,
      '',
      '# Or run:',
      ...plan.gitCommands,
      '',
      '# Note: for patches use `git diff --no-ext-diff > file.patch`; for log/show use `--ext-diff`.',
      '# Dry-run only: nothing was written. Pass --write to apply (add --force to override existing rules).',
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
  if (result.verifiedAttr) lines.push(`  git check-attr:  diff=${result.verifiedAttr}`);
  for (const warning of result.warnings ?? []) {
    lines.push(`  warning:         ${warning}`);
  }
  lines.push('  Note: use `git diff --no-ext-diff` when generating patches, and `--ext-diff` with `git show`/`git log -p`.');
  return lines.join('\n') + '\n';
}
