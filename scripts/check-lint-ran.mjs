#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run the linter, and fail if it linted NOTHING.
 *
 * The gate this replaces reported pass for months while checking nothing:
 * `pnpm lint` was `pnpm -r lint`, no package in the workspace defined a `lint`
 * script, so it printed "None of the selected packages has a lint script" and
 * exited 0. So the file count is asserted per target, not assumed.
 *
 * Performance: invokes the pinned workspace `node_modules/.bin/oxlint` binary
 * directly (avoiding `pnpm exec` startup overhead) and runs targets in
 * parallel. With `--with-ratchets` (used by `pnpm lint`), runs ONE parallel
 * `--format json` pass over all targets and evaluates `check-lint-ratchets.mjs`
 * from that same pass (overlapping the viewer `useEffect` AST scan) instead of
 * running a second full 16k-file oxlint scan.
 *
 * NOTHING in this file may call `process.exit()`. On a pipe — which is every
 * CI log and every `pnpm lint | tee` — Node's stdout is asynchronous, and
 * `process.exit()` tears the process down with the queued write still queued.
 * Set `process.exitCode` and let the process end on its own instead so Node
 * drains stdout first, at any output size, on a pipe, a file, or a TTY alike.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import {
  TARGETS,
  formatOxlintDiagnostic,
  formatOxlintSummary,
  normalizeDiagnosticFile,
  oxlintDirectArgs,
  parseOxlintJson,
  resolveOxlintBin,
  spawnOxlint,
} from './lib/oxlint-run.mjs';

export { TARGETS };

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Verify that every declared `pnpm-workspace.yaml` member root is covered by
 * `TARGETS`. Deliberately one-directional: a `TARGETS` entry with no workspace
 * glob (`scripts/`) is expected; nothing DECLARED may go unlinted (#3200).
 */
function uncoveredWorkspaceGlobs(cwd) {
  let raw;
  try {
    raw = readFileSync(join(cwd, 'pnpm-workspace.yaml'), 'utf8');
  } catch (err) {
    console.error(`lint: could not read pnpm-workspace.yaml: ${err.message}`);
    return null;
  }
  const roots = new Set();
  let inPackages = false;
  let entryLines = 0;
  let parsedEntries = 0;
  for (const line of raw.split('\n')) {
    if (/^\s*#/.test(line) || line.trim() === '') continue;
    if (/^\S/.test(line)) inPackages = /^packages\s*:/.test(line);
    if (!inPackages) continue;
    if (/^\s*-/.test(line)) entryLines += 1;
    const m = /^\s*-\s*['"]?([^'"\s]+)/.exec(line);
    if (!m) continue;
    if (m[1].startsWith('!')) {
      parsedEntries += 1;
      continue;
    }
    parsedEntries += 1;
    roots.add(m[1].split('/')[0]);
  }
  if (roots.size === 0) {
    console.error('lint: parsed no globs from pnpm-workspace.yaml — the format changed and this check is now blind.');
    console.error('      (Flow style `packages: [...]` and dashes at column 0 both land here.)');
    return null;
  }
  if (parsedEntries < entryLines) {
    console.error(
      `lint: parsed ${parsedEntries} of ${entryLines} entries in pnpm-workspace.yaml's packages: block.`,
    );
    console.error('      An entry this parser cannot read is a glob it cannot demand a lint target for,');
    console.error('      so refusing rather than reporting on a short read.');
    return null;
  }
  const covered = new Set(TARGETS.map((t) => t.dir));
  return { missing: [...roots].filter((r) => !covered.has(r)), seen: roots.size };
}

/** oxlint's summary: "Finished in Xms on N files with M rules using K threads."
 *  Anchored on "Finished in", and the LAST match wins so quoted source lines
 *  inside warnings cannot spoof a match. */
const SUMMARY_RE = /Finished in [^\n]*? on (\d[\d,]*) files with (\d+) rules/g;

/**
 * The `pnpm exec oxlint` invocation for one path. Kept exported so existing
 * tests and callers share the exact same oxlint flags (`oxlintDirectArgs`).
 */
export const oxlintArgs = (path) => ['exec', 'oxlint', ...oxlintDirectArgs([path])];

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

function parseFlags(argv) {
  let withRatchets = false;
  for (const arg of argv) {
    if (arg === '--with-ratchets') {
      withRatchets = true;
    } else {
      console.error(`lint: unknown argument: ${arg}. Supported: --with-ratchets.`);
      return null;
    }
  }
  return { withRatchets };
}

/** Run standalone default-format oxlint across all targets in parallel. */
async function runStandalone(cwd, bin, coverage) {
  const runs = await Promise.all(
    TARGETS.map(async (target) => ({
      target,
      result: await spawnOxlint(bin, oxlintDirectArgs([target.dir], { format: 'default' }), { cwd }),
    })),
  );

  let totalFiles = 0;
  let ruleCount = 0;
  let failed = 0;
  const short = [];

  for (const { target: { dir, min }, result } of runs) {
    if (result.error) {
      console.error(`lint: could not run oxlint on ${dir}: ${result.error.message}`);
      return 1;
    }
    if (result.signal) {
      console.error(`lint: oxlint on ${dir} was killed by ${result.signal}`);
      return 1;
    }
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    process.stdout.write(output);

    const finished = [...output.matchAll(SUMMARY_RE)].at(-1);
    if (!finished) {
      console.error(`lint: oxlint printed no summary for ${dir}, so it is not clear it ran at all`);
      return 1;
    }
    const files = Number(finished[1].replace(/,/g, ''));
    const rules = Number(finished[2]);
    const status = result.status ?? 1;
    totalFiles += files;
    ruleCount = Math.max(ruleCount, rules);
    if (status !== 0) failed = status;
    if (files < min) short.push({ dir, files, min });
    if (rules === 0) {
      console.error(`lint: oxlint ran with zero rules enabled on ${dir}, so it checked nothing`);
      return 1;
    }
  }

  if (short.length > 0) {
    console.error('lint: a lint target shrank past its floor, which is how this gate goes');
    console.error('      quiet — the config globs no longer match the source there:\n');
    for (const { dir, files, min } of short) {
      console.error(`      ${dir}: ${files} files (expected at least ${min})`);
    }
    return 1;
  }

  if (failed !== 0) return failed;
  console.log(
    `lint: ${totalFiles.toLocaleString()} files across ${TARGETS.length} targets (${coverage.seen} workspace globs, all covered), ${ruleCount} rules, no errors.`,
  );
  return 0;
}

/**
 * Run a single parallel `--format json` oxlint pass over all targets and feed
 * both `check-lint-ran` invariants and `check-lint-ratchets` from it, while
 * overlapping the viewer `useEffect` AST walk.
 */
async function runUnified(cwd, bin, coverage) {
  const { countViewerEffects, evaluateRatchets } = await import('./check-lint-ratchets.mjs');
  const config = join(cwd, '.oxlintrc.json');
  if (!existsSync(config)) {
    console.error(`lint: no .oxlintrc.json at ${cwd}`);
    return 1;
  }
  const missingDirs = TARGETS.map(({ dir }) => join(cwd, dir)).filter((d) => !isDir(d));
  if (missingDirs.length > 0) {
    console.error(`lint: lint target(s) missing: ${missingDirs.join(', ')}`);
    return 1;
  }

  const [runs, effects] = await Promise.all([
    Promise.all(
      TARGETS.map(async (target) => ({
        target,
        result: await spawnOxlint(bin, oxlintDirectArgs([target.dir], { config, format: 'json' }), { cwd }),
      })),
    ),
    countViewerEffects(cwd),
  ]);

  let totalFiles = 0;
  let ruleCount = 0;
  let failed = 0;
  const short = [];
  const ratchetDiagnostics = [];

  for (const { target: { dir, min }, result } of runs) {
    if (result.error) {
      console.error(`lint: could not run oxlint on ${dir}: ${result.error.message}`);
      return 1;
    }
    if (result.signal) {
      console.error(`lint: oxlint on ${dir} was killed by ${result.signal}`);
      return 1;
    }
    const { report, error: parseErr } = parseOxlintJson(result.stdout, result.stderr);
    if (parseErr) {
      console.error(`lint: ${dir}: ${parseErr}`);
      return 1;
    }
    if (!Array.isArray(report.diagnostics) || typeof report.number_of_files !== 'number') {
      console.error(`lint: oxlint printed an incomplete JSON report for ${dir}`);
      return 1;
    }

    let targetOut = '';
    let hasErrorDiag = false;
    for (const d of report.diagnostics) {
      if (d.severity === 'error') hasErrorDiag = true;
      targetOut += formatOxlintDiagnostic(d, cwd, cwd);
      if (typeof d.code === 'string') {
        ratchetDiagnostics.push({ code: d.code, file: normalizeDiagnosticFile(d.filename, cwd, cwd) });
      }
    }
    targetOut += formatOxlintSummary(report);
    process.stdout.write(targetOut);

    const files = report.number_of_files;
    const rules = typeof report.number_of_rules === 'number' ? report.number_of_rules : 0;
    const status = result.status ?? 1;
    totalFiles += files;
    ruleCount = Math.max(ruleCount, rules);
    if (status !== 0) failed = status;
    else if (hasErrorDiag) failed = 1;
    if (files < min) short.push({ dir, files, min });
    if (rules === 0) {
      console.error(`lint: oxlint ran with zero rules enabled on ${dir}, so it checked nothing`);
      return 1;
    }
  }

  let ratchetsStatus = 0;
  if (effects.error) {
    console.error(`check-lint-ratchets: ${effects.error}`);
    ratchetsStatus = 1;
  } else {
    ratchetsStatus = evaluateRatchets({
      root: cwd,
      diagnostics: ratchetDiagnostics,
      files: totalFiles,
      viewerEffects: effects.count,
    });
  }

  if (short.length > 0) {
    console.error('lint: a lint target shrank past its floor, which is how this gate goes');
    console.error('      quiet — the config globs no longer match the source there:\n');
    for (const { dir, files, min } of short) {
      console.error(`      ${dir}: ${files} files (expected at least ${min})`);
    }
    return 1;
  }

  if (failed !== 0) return failed;
  if (ratchetsStatus !== 0) return ratchetsStatus;
  console.log(
    `lint: ${totalFiles.toLocaleString()} files across ${TARGETS.length} targets (${coverage.seen} workspace globs, all covered), ${ruleCount} rules, no errors.`,
  );
  return 0;
}

/** Returns the exit code. Every path RETURNS it — never calls `process.exit()`. */
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags === null) return 1;

  const cwd = process.cwd();
  const coverage = uncoveredWorkspaceGlobs(cwd);
  if (coverage === null) return 1;
  if (coverage.missing.length > 0) {
    console.error('lint: a pnpm-workspace.yaml glob is not in TARGETS, so its source is');
    console.error('      linted by nobody and this gate would still report "no errors":\n');
    for (const dir of coverage.missing) console.error(`      ${dir}/`);
    console.error('\n      Add it to TARGETS with a floor, or remove it from the workspace.');
    return 1;
  }

  const bin = resolveOxlintBin(cwd, REPO_ROOT);
  if (!bin) {
    console.error(`lint: could not find workspace oxlint under ${cwd}/node_modules/.bin or ${REPO_ROOT}/node_modules/.bin; run pnpm install.`);
    return 1;
  }

  return flags.withRatchets ? runUnified(cwd, bin, coverage) : runStandalone(cwd, bin, coverage);
}

if (isMainEntry(import.meta.url)) {
  process.exitCode = await main();
}
