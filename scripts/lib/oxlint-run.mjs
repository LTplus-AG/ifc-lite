/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared oxlint invocation helpers for `scripts/check-lint-ran.mjs` and
 * `scripts/check-lint-ratchets.mjs`.
 *
 * Resolves the pinned workspace binary (`node_modules/.bin/oxlint`) directly
 * instead of spawning `pnpm exec oxlint`, avoiding pnpm CLI startup overhead
 * while still failing closed when the workspace install is absent (never
 * falling back to `npx` or global PATH).
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Where the source actually is, and how small each place is allowed to get.
 *
 * The floors are per target on purpose: a single combined floor cannot see one
 * target disappear (`scripts` and `examples` are smaller than any combined
 * floor). A rename or a widened ignore pattern that silences a whole directory
 * is caught against that target's own floor.
 */
export const TARGETS = [
  { dir: 'apps', min: 900 },
  { dir: 'packages', min: 1200 },
  { dir: 'scripts', min: 100 },
  { dir: 'examples', min: 15 },
];

/**
 * Build CLI arguments for the `oxlint` binary directly.
 *
 * Unused disable directives default to `error`: a directive that suppresses
 * nothing reads as a reviewed exception while nothing checks it (#12213).
 */
export function oxlintDirectArgs(
  paths,
  { config = '.oxlintrc.json', format = 'default', reportUnusedDirectives = true } = {},
) {
  const args = ['--config', config, '--format', format];
  if (reportUnusedDirectives) {
    args.push('--report-unused-disable-directives-severity', 'error');
  }
  args.push(...paths);
  return args;
}

/**
 * Resolve the pinned workspace `oxlint` entrypoint without invoking `pnpm` or
 * `npx`. Prefers the package's JavaScript CLI (`node_modules/oxlint/bin/oxlint`)
 * so `spawnOxlint` can launch `process.execPath` directly with `shell: false`
 * on every platform (avoiding Windows `cmd.exe` quoting failures when paths
 * contain spaces), falling back to `node_modules/.bin/oxlint` (for test shims).
 * Checks `cwd` first, then `repoRoot`. Returns `null` when absent so callers
 * fail closed.
 */
export function resolveOxlintBin(cwd, repoRoot) {
  const roots = cwd === repoRoot ? [repoRoot] : [cwd, repoRoot];
  const binNames = process.platform === 'win32' ? ['oxlint.cmd', 'oxlint'] : ['oxlint'];
  for (const root of roots) {
    const jsEntry = join(root, 'node_modules', 'oxlint', 'bin', 'oxlint');
    if (existsSync(jsEntry)) return jsEntry;
    for (const name of binNames) {
      const candidate = join(root, 'node_modules', '.bin', name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Return true when `filePath` is a Node JS script (package bin or node shebang). */
function isNodeScript(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  if (normalized.endsWith('/node_modules/oxlint/bin/oxlint')) return true;
  if (/\.(?:cmd|bat|exe)$/i.test(filePath)) return false;
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(64);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytes).toString('utf8');
    return /^#!.*\bnode\b/.test(head.split(/\r?\n/, 1)[0] ?? '');
  } catch {
    // swallow-ok: unreadable/non-regular path falls back to direct spawn error reporting
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Quote one argument for Windows `cmd.exe /d /s /c` fallback invocation. */
export function quoteWindowsCmdArg(arg) {
  const str = String(arg);
  if (str.length === 0) return '""';
  if (!/[\s"&|<>^()!%]/.test(str)) return str;
  const escaped = str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

/**
 * Compute `{ command, args, options }` to spawn `bin` safely without a shell
 * when possible (including paths containing spaces on Windows).
 */
export function buildOxlintSpawnSpec(bin, args, { cwd, platform = process.platform, execPath = process.execPath } = {}) {
  if (isNodeScript(bin)) {
    return {
      command: execPath,
      args: [bin, ...args],
      options: { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    };
  }
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)) {
    const cmdLine = [bin, ...args].map(quoteWindowsCmdArg).join(' ');
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      options: { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsVerbatimArguments: true },
    };
  }
  return {
    command: bin,
    args,
    options: { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false },
  };
}

/**
 * Spawn `oxlint` asynchronously and collect its full stdout/stderr buffers so
 * multiple targets (and Node-side AST checks) can execute concurrently without
 * `spawnSync` buffer caps or serialising across targets.
 */
export function spawnOxlint(bin, args, { cwd }) {
  return new Promise((done) => {
    const spec = buildOxlintSpawnSpec(bin, args, { cwd });
    const child = spawn(spec.command, spec.args, spec.options);
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      done(result);
    };
    child.stdout.on('data', (chunk) => outChunks.push(chunk));
    child.stderr.on('data', (chunk) => errChunks.push(chunk));
    child.on('error', (error) => {
      finish({
        status: null,
        signal: null,
        error,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
    child.on('close', (status, signal) => {
      finish({
        status,
        signal,
        error: null,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
  });
}

/**
 * Parse oxlint's `--format json` stdout.
 *
 * oxlint >=1.83 prints a plain-text "No files found to lint." line before the
 * JSON object when a run lints zero files, so parse starting from the first
 * `{` so callers still see `number_of_files: 0` instead of a JSON parse error.
 */
export function parseOxlintJson(stdout, stderr = '') {
  const jsonStart = stdout.indexOf('{');
  const raw = jsonStart >= 0 ? stdout.slice(jsonStart) : stdout;
  try {
    return { report: JSON.parse(raw), error: null };
  } catch (err) {
    return {
      report: null,
      error: `oxlint's JSON report did not parse (${err.message}). stderr:\n${stderr}`,
    };
  }
}

/** Normalize a diagnostic's filename to a POSIX path relative to `root`. */
export function normalizeDiagnosticFile(filename, root, cwd = root) {
  return relative(root, resolve(cwd, filename)).split('\\').join('/');
}

/** Format one JSON diagnostic for human/CI output. */
export function formatOxlintDiagnostic(diagnostic, root, cwd = root) {
  const icon = diagnostic.severity === 'error' ? 'x' : '!';
  const code = diagnostic.code ? `${diagnostic.code}: ` : '';
  const span = diagnostic.labels?.[0]?.span;
  const loc = span ? `:${span.line}:${span.column}` : '';
  const file = diagnostic.filename ? normalizeDiagnosticFile(diagnostic.filename, root, cwd) : '<unknown>';
  const help = diagnostic.help ? `\n    help: ${diagnostic.help}` : '';
  return `  ${icon} ${code}${diagnostic.message}\n    at ${file}${loc}${help}\n`;
}

/** Format oxlint-compatible per-target summary lines from a JSON report. */
export function formatOxlintSummary(report) {
  const diagnostics = Array.isArray(report.diagnostics) ? report.diagnostics : [];
  let errors = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') errors += 1;
  }
  const warnings = diagnostics.length - errors;
  const ms = Math.round((typeof report.start_time === 'number' ? report.start_time : 0) * 1000);
  const threads = typeof report.threads_count === 'number' ? report.threads_count : 1;
  return (
    `Found ${warnings} warnings and ${errors} errors.\n` +
    `Finished in ${ms}ms on ${report.number_of_files} files with ${report.number_of_rules} rules using ${threads} threads.\n`
  );
}
