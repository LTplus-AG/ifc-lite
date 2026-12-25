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
import { existsSync } from 'node:fs';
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
 * Resolve the pinned workspace `oxlint` binary without invoking `pnpm` or
 * `npx`. Checks `cwd` first (supporting isolated fixture trees), then
 * `repoRoot`. Returns `null` when absent so callers fail closed.
 */
export function resolveOxlintBin(cwd, repoRoot) {
  const names = process.platform === 'win32' ? ['oxlint.cmd', 'oxlint'] : ['oxlint'];
  const roots = cwd === repoRoot ? [repoRoot] : [cwd, repoRoot];
  for (const root of roots) {
    for (const name of names) {
      const candidate = join(root, 'node_modules', '.bin', name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Spawn `oxlint` asynchronously and collect its full stdout/stderr buffers so
 * multiple targets (and Node-side AST checks) can execute concurrently without
 * `spawnSync` buffer caps or serialising across targets.
 */
export function spawnOxlint(bin, args, { cwd }) {
  return new Promise((done) => {
    const useShell = process.platform === 'win32' && /\.cmd$/i.test(bin);
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: useShell });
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
