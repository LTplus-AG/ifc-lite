#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Count ratchets over debt `pnpm lint` reports but does not block on. Each
 * row in `RATCHETS` below has a committed baseline of `{ key: count }`, and
 * the gate fails when a key's count RISES above its row:
 *
 * - `jsx-a11y` (#5607): oxlint's jsx-a11y warnings per file.
 * - `exhaustive-deps` (#12212): oxlint's `react-hooks(exhaustive-deps)`
 *   warnings per file.
 * - `set-state-in-effect` (#12220): oxlint's `react(set-state-in-effect)`
 *   warnings per file.
 * - `viewer-use-effect` (#12212): the total number of `useEffect` calls in
 *   viewer production code, one row.
 *
 * One-way on purpose. A key that FALLS below its row is reported with a note
 * to lower it, and `--update` records that with no `--allow-raise`, but it
 * does not fail: concurrent PRs fixing warnings must not turn main red. The
 * comparison lives in `scripts/lib/count-ratchet.mjs`.
 *
 * `pnpm lint` runs `check-lint-ran.mjs --with-ratchets`, which feeds this
 * module's `evaluateRatchets` from its single oxlint pass instead of running a
 * second 16k-file scan. Running this script directly still works standalone
 * (and for `--update` / `--root` workflows), invoking the workspace `oxlint`
 * binary directly and overlapping the viewer AST walk with oxlint.
 *
 * Flags:
 *   --root <dir>       lint this tree (its .oxlintrc.json, its baselines) instead of the repo
 *   --update           re-record every baseline
 *   --allow-raise      with --update, permit a count to increase
 */

import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compareToBaseline } from './lib/count-ratchet.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import {
  TARGETS,
  normalizeDiagnosticFile,
  oxlintDirectArgs,
  parseOxlintJson,
  resolveOxlintBin,
  spawnOxlint,
} from './lib/oxlint-run.mjs';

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
    count: ({ viewerEffects }) => ({ [VIEWER_SRC]: viewerEffects }),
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

function reportError(message) {
  console.error(`check-lint-ratchets: ${message}`);
  return 1;
}

function parseArgs(argv) {
  const out = { root: REPO_ROOT, update: false, allowRaise: false, error: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--root') {
      if (argv[i + 1] === undefined) {
        out.error = '--root needs a value. Pass a path after --root.';
        return out;
      }
      out.root = resolve(argv[i + 1]);
      i += 1;
    } else if (flag === '--update') {
      out.update = true;
    } else if (flag === '--allow-raise') {
      out.allowRaise = true;
    } else {
      out.error = `unknown argument: ${flag}. Supported: --root, --update, --allow-raise.`;
      return out;
    }
  }
  if (out.allowRaise && !out.update) out.error = '--allow-raise only means something with --update';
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

/** Declarations, test files, and anything under a test or fixture directory. */
const NOT_PRODUCTION = /\.d\.ts$|\.(test|spec)\.tsx?$|(^|\/)(test|__tests?__|__fixtures__)\//;
const isViewerProductionFile = (rel) => /\.tsx?$/.test(rel) && !NOT_PRODUCTION.test(rel);

/**
 * `useEffect(...)` and `React.useEffect(...)` calls in viewer production
 * code, from the TypeScript AST so a comment or string that mentions one is
 * not counted. Yields to the event loop periodically so concurrent oxlint
 * child stdout pipes drain without blocking. Fails closed when the directory
 * is missing.
 */
export async function countViewerEffects(root) {
  const dir = join(root, VIEWER_SRC);
  if (!isDir(dir)) {
    return { count: null, error: `${VIEWER_SRC} is missing under ${root}; its useEffect count would go unmeasured.` };
  }
  let count = 0;
  let parsed = 0;
  for (const entry of readdirSync(dir, { recursive: true })) {
    const rel = String(entry).split('\\').join('/');
    if (!isViewerProductionFile(rel)) continue;
    const path = join(dir, rel);
    const text = readFileSync(path, 'utf8');
    // Most files never mention it; only the rest pay for a parse.
    if (!text.includes('useEffect')) continue;
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      false,
      rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : '';
        if (name === 'useEffect') count += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    parsed += 1;
    if ((parsed & 15) === 0) await new Promise((r) => setImmediate(r));
  }
  return { count, error: null };
}

/**
 * Lint every target once via the pinned workspace `oxlint` binary and return
 * diagnostics with repo-relative paths. Fails closed on any missing/truncated
 * report.
 */
async function lintStandalone(root) {
  const config = join(root, '.oxlintrc.json');
  if (!existsSync(config)) {
    return { error: `no .oxlintrc.json at ${root}. Pass --root <repo-root> to point at a real checkout.` };
  }
  const dirs = TARGETS.map(({ dir }) => join(root, dir));
  const missing = dirs.filter((d) => !isDir(d));
  if (missing.length > 0) {
    return {
      error: `lint target(s) missing: ${missing.join(', ')}. check-lint-ran.mjs TARGETS names them; a missing one would go unmeasured.`,
    };
  }
  const bin = resolveOxlintBin(root, REPO_ROOT);
  if (!bin) {
    return { error: `could not find workspace oxlint under ${REPO_ROOT}/node_modules/.bin; run pnpm install.` };
  }

  const result = await spawnOxlint(
    bin,
    oxlintDirectArgs(dirs, { config, format: 'json', reportUnusedDirectives: false }),
    { cwd: REPO_ROOT },
  );
  if (result.error) return { error: `could not run oxlint: ${result.error.message}` };
  if (result.signal) return { error: `oxlint was killed by ${result.signal}; its report is incomplete.` };

  const { report, error: parseErr } = parseOxlintJson(result.stdout, result.stderr);
  if (parseErr) return { error: parseErr };
  if (!Array.isArray(report.diagnostics) || !(report.number_of_files > 0)) {
    return {
      error: `oxlint reported ${report.number_of_files} file(s) linted; exiting 0 would certify a tree nobody looked at.`,
    };
  }
  const diagnostics = report.diagnostics
    .filter((d) => typeof d.code === 'string')
    .map((d) => ({ code: d.code, file: normalizeDiagnosticFile(d.filename, root, REPO_ROOT) }));
  return { diagnostics, files: report.number_of_files, error: null };
}

function readBaseline(path) {
  try {
    return { data: JSON.parse(readFileSync(path, 'utf8')), error: null };
  } catch (err) {
    return {
      data: null,
      error: `cannot parse baseline ${path}: ${err.message}. Fix the JSON by hand or regenerate it with --update.`,
    };
  }
}

function sortedObject(counts) {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

/**
 * Evaluate all ratchets against pre-collected oxlint diagnostics and viewer
 * `useEffect` counts. Returns exit code `0` or `1` without calling
 * `process.exit()`, so callers with buffered stdout drain cleanly on pipes.
 */
export function evaluateRatchets({ root, diagnostics, files, viewerEffects, update = false, allowRaise = false }) {
  const results = [];
  for (const ratchet of RATCHETS) {
    const path = join(root, ratchet.baseline);
    let baseline = null;
    if (existsSync(path)) {
      const read = readBaseline(path);
      if (read.error) return reportError(read.error);
      baseline = read.data;
    }
    results.push({ ratchet, path, baseline, counts: ratchet.count({ diagnostics, viewerEffects, root }) });
  }

  if (update) {
    const raised = results.flatMap(({ ratchet, baseline, counts }) =>
      compareToBaseline(counts, baseline ?? {}).regressions.map(
        ({ key, count, allowed }) => `${ratchet.id}: ${key}: ${allowed} -> ${count}`,
      ),
    );
    if (raised.length > 0 && !allowRaise) {
      return reportError(
        `refusing to raise the ratchet.\n\nCount(s) above their baseline row:\n\n${raised.join('\n')}\n\n` +
          'Fix the new hits instead. If the increase is genuinely intentional,\n' +
          're-run with --allow-raise.\n\nNothing was written.',
      );
    }
    // Printed even when allowed, so one --allow-raise cannot hide another ratchet's rise.
    for (const row of raised) console.log(`raised: ${row}`);
    for (const { ratchet, path, counts } of results) {
      writeFileSync(path, `${JSON.stringify(sortedObject(counts), null, 2)}\n`);
      console.log(
        `check-lint-ratchets: wrote ${Object.keys(counts).length} row(s) to ${ratchet.baseline} (${total(counts)} ${ratchet.what}).`,
      );
    }
    return 0;
  }

  const missing = results.filter(({ baseline }) => baseline === null).map(({ path }) => path);
  if (missing.length > 0) return reportError(`no baseline at ${missing.join(', ')}. Run: ${SELF} --update --allow-raise`);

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
    // Reported, never failed: a decrease must not turn main red.
    for (const { key, count, allowed } of improvements) {
      console.log(`note: ${ratchet.id}: ${key}: ${count}, baseline ${allowed}; lower the baseline with \`${SELF} --update\``);
    }
    if (regressions.length === 0) {
      console.log(`check-lint-ratchets: ${ratchet.id} OK (${Object.keys(counts).length} row(s), ${total(counts)} ${ratchet.what})`);
    }
  }
  if (failed) return 1;
  console.log(`check-lint-ratchets: OK (${files} file(s) linted)`);
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) return reportError(args.error);

  // Overlap the oxlint subprocess with the Node-side viewer AST walk, but keep
  // oxlint's error precedence (e.g. missing target / zero files linted wins
  // over a missing viewer directory).
  const [measured, effects] = await Promise.all([lintStandalone(args.root), countViewerEffects(args.root)]);
  if (measured.error) return reportError(measured.error);
  if (effects.error) return reportError(effects.error);

  return evaluateRatchets({
    root: args.root,
    diagnostics: measured.diagnostics,
    files: measured.files,
    viewerEffects: effects.count,
    update: args.update,
    allowRaise: args.allowRaise,
  });
}

if (isMainEntry(import.meta.url)) {
  process.exitCode = await main();
}
