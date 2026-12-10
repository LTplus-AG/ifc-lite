#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Count ratchets over debt `pnpm lint` reports but does not block on. Each
 * row in `RATCHETS` below has a committed baseline of `{ key: count }`, and
 * the gate fails when a key's count RISES above its row:
 *
 * - `jsx-a11y` (#5607): oxlint's jsx-a11y warnings per file. The plugin runs
 *   at WARN, and when this was wired the viewer carried hundreds of
 *   accessibility defects (unnamed icon buttons, unlabelled controls,
 *   clickable divs without keyboard handling) with nothing stopping the count
 *   growing.
 * - `exhaustive-deps` (#12212): oxlint's `react-hooks(exhaustive-deps)`
 *   warnings per file. 378 hits when the react plugin was enabled, many of
 *   them judgement calls, so the rule stays at WARN and only a rise fails.
 * - `set-state-in-effect` (#12220): oxlint's `react(set-state-in-effect)`
 *   warnings per file. 219 when triaged, many of them state reset or copied
 *   from props inside an effect: an extra render showing stale state first.
 * - `viewer-use-effect` (#12212): the total number of `useEffect` calls in
 *   viewer production code, one row. Most effects there sync state that could
 *   be derived during render or read from the store. A total, not per file, so
 *   moving an effect is free; it matches the name `useEffect` (bare or as a
 *   property), so an aliased import and `useLayoutEffect` are stated holes. Two
 *   PRs raising the one row to the same number merge without a conflict and
 *   leave main red, so the failure text says to re-record a raise on fresh main.
 *
 * One-way on purpose. A key that FALLS below its row is reported with a note
 * to lower it, and `--update` records that with no `--allow-raise`, but it
 * does not fail: these baselines have 100+ non-zero rows over files other PRs
 * edit concurrently, and a PR that fixes warnings in one of them without
 * touching the baseline (any PR branched before it existed) would otherwise
 * merge green and turn main's Lint red with no regression anywhere. Review on
 * #5638 measured exactly that: two jsx-a11y rows (Section2DPanel.tsx 7 -> 0,
 * SpaceMousePanel.tsx 2 -> 1) went stale on main within a day. The
 * comparison lives in `scripts/lib/count-ratchet.mjs`, shared with the axe
 * scan in the viewer smoke e2e.
 *
 * It lints the same directories as `pnpm lint` (`TARGETS` in
 * `check-lint-ran.mjs`, which also owns their file-count floors) with the
 * root's own `.oxlintrc.json`, once, so the rules counted here are exactly
 * the rules the lint lane reports.
 *
 * Flags:
 *   --root <dir>       lint this tree (its .oxlintrc.json, its baselines) instead of the repo
 *   --update           re-record every baseline
 *   --allow-raise      with --update, permit a count to increase
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { TARGETS } from './check-lint-ran.mjs';
import { compareToBaseline } from './lib/count-ratchet.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPTS_DIR, '..');
const SELF = 'node scripts/check-lint-ratchets.mjs';
const VIEWER_SRC = 'apps/viewer/src';

const SEE_THEM = 'See them with: pnpm exec oxlint --config .oxlintrc.json <file>\n';
/** Printed for `perFile` ratchets: a pure move shows up as a new path with no allowance. */
const MOVED = `A moved or renamed file keeps its old row; re-record with: ${SELF} --update --allow-raise\n`;

/** Diagnostics whose oxlint `code` matches, counted per repo-relative file. */
function countPerFile(diagnostics, matches) {
  const counts = {};
  for (const d of diagnostics) {
    if (matches(d.code)) counts[d.file] = (counts[d.file] ?? 0) + 1;
  }
  return counts;
}

const RATCHETS = [
  {
    id: 'jsx-a11y',
    perFile: true,
    baseline: 'scripts/jsx-a11y-baseline.json',
    what: 'jsx-a11y warnings',
    // oxlint reports a plugin rule as `jsx-a11y(<rule>)`.
    count: ({ diagnostics }) => countPerFile(diagnostics, (code) => code.startsWith('jsx-a11y(')),
    fix:
      SEE_THEM +
      'Give icon-only buttons an aria-label, associate labels with their controls, and use\n' +
      'a <button> rather than a clickable <div>.',
  },
  {
    id: 'exhaustive-deps',
    perFile: true,
    baseline: 'scripts/exhaustive-deps-baseline.json',
    what: 'react-hooks(exhaustive-deps) warnings',
    count: ({ diagnostics }) => countPerFile(diagnostics, (code) => code === 'react-hooks(exhaustive-deps)'),
    fix:
      SEE_THEM +
      'List every value the hook reads in its dependency array. If that re-runs it too often,\n' +
      'the hook is usually deriving state (compute it during render or in a store selector)\n' +
      'or reacting to an event (do it in the handler). A deliberate omission takes\n' +
      '`// eslint-disable-next-line react-hooks/exhaustive-deps` on the line directly above\n' +
      'the one oxlint reports, with the reason.',
  },
  {
    id: 'set-state-in-effect',
    perFile: true,
    baseline: 'scripts/set-state-in-effect-baseline.json',
    what: 'react(set-state-in-effect) warnings',
    count: ({ diagnostics }) => countPerFile(diagnostics, (code) => code === 'react(set-state-in-effect)'),
    fix:
      SEE_THEM +
      'A setState called straight from an effect renders twice, the first time with stale state.\n' +
      '- reset state when a prop changes with a `key` on the component, or by comparing the\n' +
      '  previous prop during render (https://react.dev/learn/you-might-not-need-an-effect);\n' +
      '- compute a value from props or the store during render instead of copying it into state;\n' +
      '- set state in the event handler, or in the async callback once its result arrives.\n' +
      'A real sync with an outside system (layout measured in useLayoutEffect) takes\n' +
      '`// eslint-disable-next-line react/set-state-in-effect` on the line directly above\n' +
      'the one oxlint reports, with the reason.',
  },
  {
    id: 'viewer-use-effect',
    baseline: 'scripts/viewer-use-effect-baseline.json',
    what: `useEffect calls in ${VIEWER_SRC} production code`,
    count: ({ root }) => ({ [VIEWER_SRC]: countViewerEffects(root) }),
    fix:
      'Most effects here copy state that already has a source. Instead of a new effect:\n' +
      '- derive the value during render: a `useViewerStore(selector)` read, or useMemo;\n' +
      '- subscribe to an outside store with useSyncExternalStore, or with a store.subscribe\n' +
      '  binding outside React (see apps/viewer/src/store/mutation-view-store-binding.ts);\n' +
      '- do event-driven work in the event handler that causes it.\n' +
      'See https://react.dev/learn/you-might-not-need-an-effect\n' +
      'Swapping in useLayoutEffect or an alias passes this count; it is not a fix.\n' +
      'This is one shared row: rebase on main and re-record right before merging a raise,\n' +
      'or two raises to the same number merge cleanly and leave main red.',
  },
];

function fail(message) {
  console.error(`check-lint-ratchets: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { root: REPO_ROOT, update: false, allowRaise: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--root') {
      if (argv[i + 1] === undefined) fail('--root needs a value. Pass a path after --root.');
      out.root = resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--update') {
      out.update = true;
    } else if (flag === '--allow-raise') {
      out.allowRaise = true;
    } else {
      fail(`unknown argument: ${flag}. Supported: --root, --update, --allow-raise.`);
    }
  }
  if (out.allowRaise && !out.update) fail('--allow-raise only means something with --update');
  return out;
}

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Lint every target once and return its diagnostics with repo-relative
 * paths. Fails closed on anything that is not a complete oxlint JSON report:
 * a gate that reads a missing or truncated report as "no warnings" would
 * pass having looked at nothing.
 */
function lint(root) {
  const config = join(root, '.oxlintrc.json');
  if (!existsSync(config)) fail(`no .oxlintrc.json at ${root}. Pass --root <repo-root> to point at a real checkout.`);
  const dirs = TARGETS.map(({ dir }) => join(root, dir));
  const missing = dirs.filter((d) => !isDir(d));
  if (missing.length > 0) {
    fail(`lint target(s) missing: ${missing.join(', ')}. check-lint-ran.mjs TARGETS names them; a missing one would go unmeasured.`);
  }

  // Run from the repo so `pnpm exec` resolves the pinned workspace oxlint
  // (never npx, which downloads an unpinned one; see check-lint-ran.mjs).
  const result = spawnSync(
    'pnpm',
    ['exec', 'oxlint', '--config', config, '--format', 'json', ...dirs],
    { cwd: REPO_ROOT, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.error) fail(`could not run oxlint: ${result.error.message}`);
  if (result.signal) fail(`oxlint was killed by ${result.signal}; its report is incomplete.`);

  // oxlint 1.83 prints a plain-text "No files found to lint." line BEFORE the
  // JSON when a run lints nothing, so parse from the report's opening brace;
  // otherwise the zero-files guard below is unreachable and an empty tree
  // reads as a parse error instead of what it is.
  const jsonStart = result.stdout.indexOf('{');
  let report;
  try {
    report = JSON.parse(jsonStart >= 0 ? result.stdout.slice(jsonStart) : result.stdout);
  } catch (err) {
    fail(`oxlint's JSON report did not parse (${err.message}). stderr:\n${result.stderr}`);
  }
  if (!Array.isArray(report.diagnostics) || !(report.number_of_files > 0)) {
    fail(`oxlint reported ${report.number_of_files} file(s) linted; exiting 0 would certify a tree nobody looked at.`);
  }
  const diagnostics = report.diagnostics
    .filter((d) => typeof d.code === 'string')
    .map((d) => ({ code: d.code, file: relative(root, resolve(REPO_ROOT, d.filename)).split('\\').join('/') }));
  return { diagnostics, files: report.number_of_files };
}

/** Declarations, test files, and anything under a test or fixture directory. */
const NOT_PRODUCTION = /\.d\.ts$|\.(test|spec)\.tsx?$|(^|\/)(test|__tests?__|__fixtures__)\//;
const isViewerProductionFile = (rel) => /\.tsx?$/.test(rel) && !NOT_PRODUCTION.test(rel);

/**
 * `useEffect(...)` and `React.useEffect(...)` calls in viewer production
 * code, from the TypeScript AST so a comment or string that mentions one is
 * not counted. Fails closed when the directory is missing: zero effects in a
 * tree that has no viewer would read as an improvement.
 */
function countViewerEffects(root) {
  const dir = join(root, VIEWER_SRC);
  if (!isDir(dir)) fail(`${VIEWER_SRC} is missing under ${root}; its useEffect count would go unmeasured.`);
  let count = 0;
  for (const entry of readdirSync(dir, { recursive: true })) {
    const rel = String(entry).split('\\').join('/');
    if (!isViewerProductionFile(rel)) continue;
    const path = join(dir, rel);
    const text = readFileSync(path, 'utf8');
    // Most files never mention it; only the rest pay for a parse.
    if (!text.includes('useEffect')) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false,
      rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee) ? callee.text
          : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
        if (name === 'useEffect') count += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return count;
}

function readBaseline(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    fail(`cannot parse baseline ${path}: ${err.message}. Fix the JSON by hand or regenerate it with --update.`);
  }
}

function sortedObject(counts) {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

const args = parseArgs(process.argv.slice(2));
const measured = lint(args.root);
const results = RATCHETS.map((ratchet) => {
  const path = join(args.root, ratchet.baseline);
  // null = no baseline yet: --update starts from {}, a check fails.
  const baseline = existsSync(path) ? readBaseline(path) : null;
  return { ratchet, path, baseline, counts: ratchet.count({ ...measured, root: args.root }) };
});

if (args.update) {
  const raised = results.flatMap(({ ratchet, baseline, counts }) =>
    compareToBaseline(counts, baseline ?? {}).regressions
      .map(({ key, count, allowed }) => `${ratchet.id}: ${key}: ${allowed} -> ${count}`));
  if (raised.length > 0 && !args.allowRaise) {
    fail(
      `refusing to raise the ratchet.\n\nCount(s) above their baseline row:\n\n${raised.join('\n')}\n\n` +
        `Fix the new hits instead. If the increase is genuinely intentional,\n` +
        `re-run with --allow-raise.\n\nNothing was written.`,
    );
  }
  // Printed even when allowed, so one --allow-raise cannot hide another ratchet's rise.
  for (const row of raised) console.log(`raised: ${row}`);
  for (const { ratchet, path, counts } of results) {
    writeFileSync(path, `${JSON.stringify(sortedObject(counts), null, 2)}\n`);
    console.log(`check-lint-ratchets: wrote ${Object.keys(counts).length} row(s) to ${ratchet.baseline} (${total(counts)} ${ratchet.what}).`);
  }
  process.exit(0);
}

const missing = results.filter(({ baseline }) => baseline === null).map(({ path }) => path);
if (missing.length > 0) fail(`no baseline at ${missing.join(', ')}. Run: ${SELF} --update --allow-raise`);
let failed = false;
for (const { ratchet, baseline, counts } of results) {
  const { regressions, improvements } = compareToBaseline(counts, baseline);
  if (regressions.length > 0) {
    failed = true;
    console.error(`check-lint-ratchets: ${ratchet.what} increased:\n`);
    for (const { key, count, allowed } of regressions) {
      console.error(`  ${key}: ${count} (baseline ${allowed}, +${count - allowed})`);
    }
    console.error(
      `\n${ratchet.fix}\n${ratchet.perFile ? MOVED : ''}If the increase is genuinely intentional: ${SELF} --update --allow-raise\n`,
    );
  }
  // Reported, never failed: see the header for why a decrease must not turn
  // main red.
  for (const { key, count, allowed } of improvements) {
    console.log(`note: ${ratchet.id}: ${key}: ${count}, baseline ${allowed}; lower the baseline with \`${SELF} --update\``);
  }
  if (regressions.length === 0) {
    console.log(`check-lint-ratchets: ${ratchet.id} OK (${Object.keys(counts).length} row(s), ${total(counts)} ${ratchet.what})`);
  }
}
if (failed) process.exit(1);
console.log(`check-lint-ratchets: OK (${measured.files} file(s) linted)`);
