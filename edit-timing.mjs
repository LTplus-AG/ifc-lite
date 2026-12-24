/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compares two commits: writing and recording 100,000 property edits in the
 * viewer's store, and undoing and redoing 10,000. Not for merging.
 *
 *   node edit-timing.mjs prepare <base> <head>   checkouts, install, build (no Rust)
 *   node edit-timing.mjs measure <base> <head>   three runs each, alternating
 *   node edit-timing.mjs clean   <base> <head>   removes the two checkouts again
 *
 * Run it in a clone of the repository. --dir=<folder> says where the checkouts
 * go (default: a folder in the system's temporary folder), --runs=<n> how often
 * each commit runs.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const [step, ...shas] = args.filter((arg) => !arg.startsWith('--'));
if (!['prepare', 'measure', 'clean'].includes(step) || shas.length !== 2 || shas.some((sha) => !/^[0-9a-f]{40}$/.test(sha)) || shas[0] === shas[1]) {
  console.error('Usage: node edit-timing.mjs prepare|measure|clean <base, 40 digits> <head, 40 digits> [--dir=<folder>] [--runs=3]');
  process.exit(2);
}
const root = resolve(option('dir', join(tmpdir(), 'ifc-edit-timing'))), runs = Number(option('runs', 3));
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number from 1');
const checkouts = shas.map((sha, index) => ({ sha, label: ['base', 'head'][index], dir: join(root, sha.slice(0, 10)) }));
const BENCH = 'src/store/slices/edit-timing.tmp.ts';

/** One process measures once, after a small round that warms the code up. */
const source = `
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store/index.js';

function round(count: number, undoCount: number) {
  const view = new MutablePropertyView(null, 'm');
  useViewerStore.setState({ mutationViews: new Map([['m', view]]), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set() });
  const store = () => useViewerStore.getState();
  const time = (work: () => void) => { (globalThis as { gc?: () => void }).gc?.(); const start = performance.now(); work(); return performance.now() - start; };
  const set = (id: number) => view.setProperty(id, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label);
  const chunks: Mutation[][] = [];
  const write = time(() => { for (let from = 1; from <= count; from += 500) chunks.push(Array.from({ length: 500 }, (_, i) => set(from + i))); });
  const record = time(() => { let batch: string | undefined; for (const chunk of chunks) batch = store().recordMutationBatch('m', chunk, batch) ?? batch; });
  if (store().undoStacks.get('m')!.length !== count) throw new Error('not every edit was recorded');
  const more = Array.from({ length: undoCount }, (_, i) => set(count + i + 1));
  store().recordMutationBatch('m', more);
  const undo = time(() => store().undo('m'));
  if (view.getPropertyValue(count + 1, 'Pset_Bulk', 'Code') !== null || view.getPropertyValue(1, 'Pset_Bulk', 'Code') !== 'X') throw new Error('undo did not take back exactly the last step');
  const redo = time(() => store().redo('m'));
  if (view.getPropertyValue(count + undoCount, 'Pset_Bulk', 'Code') !== 'X') throw new Error('redo did not bring the step back');
  return { write, record, undo, redo };
}
round(10_000, 1_000);
console.log('RESULT ' + JSON.stringify(round(100_000, 10_000)));
process.exit(0);
`;
const NAMES = { write: 'write 100,000 edits', record: 'record 100,000 edits', undo: 'undo 10,000 edits', redo: 'redo 10,000 edits' };

/** The package build compiles Rust when it finds wasm-pack, also in ~/.cargo. It gets a search path and a home
 * folder without it, and then uses the prebuilt engine. */
function withoutRust() {
  const bin = join(root, 'bin'), home = join(root, 'home');
  for (const dir of [bin, home]) mkdirSync(dir, { recursive: true });
  const pnpm = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'pnpm')).find((file) => existsSync(file));
  if (!pnpm) throw new Error('pnpm is not on the search path');
  for (const [name, file] of [['node', process.execPath], ['pnpm', pnpm]]) writeFileSync(join(bin, name), `#!/bin/sh\nexec "${file}" "$@"\n`, { mode: 0o755 });
  return { ...process.env, HOME: home, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
    COREPACK_HOME: process.env.COREPACK_HOME ?? join(homedir(), '.cache/node/corepack') };
}

function run(command, argv, cwd, env = process.env) {
  console.log(`> ${command} ${argv.join(' ')}`);
  const { status, error } = spawnSync(command, argv, { cwd, env, stdio: 'inherit' });
  if (error || status !== 0) throw new Error(`${command} ${argv[0]} failed: ${error?.message ?? `exit ${status}`}`);
}

function prepare() {
  mkdirSync(root, { recursive: true });
  for (const { sha, dir } of checkouts) {
    if (existsSync(dir)) throw new Error(`${dir} is there already; run "clean" first`);
    if (spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) run('git', ['fetch', '-q', 'origin', sha]);
    run('git', ['worktree', 'add', '-q', '--detach', dir, sha]);
    run('pnpm', ['install', '--frozen-lockfile'], dir);
    run('node', ['scripts/fetch-prebuilt-wasm.mjs'], dir);
    run('pnpm', ['exec', 'turbo', 'run', 'build', '--filter=@ifc-lite/viewer^...'], dir, withoutRust());
  }
}

function once({ dir, sha }) {
  const viewer = join(dir, 'apps/viewer');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout?.trim();
  if (head !== sha) throw new Error(`${dir} is not at ${sha}; run "prepare" first`);
  writeFileSync(join(viewer, BENCH), source);
  try {
    const { stdout, stderr, status } = spawnSync(process.execPath, ['--expose-gc', '--import', 'tsx', '--import', './src/test/vite-module-hooks.mjs', BENCH],
      { cwd: viewer, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const line = stdout?.split('\n').find((text) => text.startsWith('RESULT '));
    if (status !== 0 || !line) throw new Error(`the run failed (exit ${status})\n${stderr?.slice(-3000)}`);
    return JSON.parse(line.slice(7));
  } finally { rmSync(join(viewer, BENCH), { force: true }); }
}

const sorted = (values) => [...values].sort((a, b) => a - b);
const median = (values) => { const s = sorted(values), half = s.length >> 1; return s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2; };
const ms = (value) => `${value.toFixed(value < 100 ? 1 : 0)} ms`;

function measure() {
  const results = { base: [], head: [] }, loads = [];
  console.log(`${process.platform} ${process.arch}, ${cpus().length} CPUs, node ${process.version}`);
  for (const { label, sha } of checkouts) console.log(`${label}: ${sha}`);
  for (let i = 0; i < runs; i += 1) {
    // base head, head base, base head: neither always runs on the warmer machine.
    for (const checkout of i % 2 ? [...checkouts].reverse() : checkouts) {
      loads.push(loadavg()[0]);
      const result = once(checkout);
      results[checkout.label].push(result);
      console.log(`run ${i + 1} ${checkout.label}: ${Object.entries(result).map(([key, value]) => `${key} ${ms(value)}`).join(', ')} (load ${loads.at(-1).toFixed(1)})`);
    }
  }
  console.log('\n| | base median (min to max) | head median (min to max) | head / base |\n|---|---|---|---|');
  for (const [key, name] of Object.entries(NAMES)) {
    const [base, head] = ['base', 'head'].map((label) => results[label].map((result) => result[key]));
    const cell = (values) => `${ms(median(values))} (${ms(Math.min(...values))} to ${ms(Math.max(...values))})`;
    const overlap = Math.max(...base) >= Math.min(...head) && Math.max(...head) >= Math.min(...base);
    console.log(`| ${name} | ${cell(base)} | ${cell(head)} | ${(median(head) / median(base)).toFixed(2)}${overlap ? ', ranges overlap' : ''} |`);
  }
  const quiet = Math.max(...loads) <= cpus().length / 2;
  console.log(`\nLoad before the runs: ${loads.map((load) => load.toFixed(1)).join(', ')}. ${quiet ? 'The machine was quiet.' : 'The machine was NOT quiet; do not compare these numbers.'}`);
}

function clean() {
  for (const { dir } of checkouts) if (existsSync(dir)) run('git', ['worktree', 'remove', '--force', dir]);
  for (const name of ['bin', 'home']) rmSync(join(root, name), { recursive: true, force: true });
}

const started = Date.now();
({ prepare, measure, clean })[step]();
console.log(`${step} took ${((Date.now() - started) / 60_000).toFixed(1)} min`);
