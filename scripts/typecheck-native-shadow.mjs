#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript 7 shadow typecheck: run the repo's TS6 `tsc` and the native TS7
 * `tsc` (root dev dep `typescript-7`) over the same programs and compare.
 *
 * patches/typescript@7.0.2.patch drops TS7's `bin` so root `.bin/tsc` stays
 * TS6; TS7's launcher needs that entry, so this starts its native executable.
 *
 * Programs: the apps' `tsc --noEmit` programs, the `typecheck:tail` programs,
 * and the package test programs `typecheck-tests.mjs --all` checks. Needs the
 * built dists, as the required Typecheck lane does.
 *
 * An error is keyed by `file(line,col)` only: TS7 renames some codes and
 * rewords messages. Exit 1 when a location is reported by one compiler and not
 * the other. Wall times go to stdout and, in CI, the job summary.
 *
 * Usage: node scripts/typecheck-native-shadow.mjs   (pnpm typecheck:native)
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { TSC, packageTestPrograms } from './typecheck-tests.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JOBS = 2;
const DIAGNOSTIC_RE = /^(.+?)\((\d+),(\d+)\): error TS\d+:/;
// `tsc --noEmit` or `node ... node_modules/typescript/bin/tsc --noEmit`.
const PLAIN_TSC_RE = /(^|[\s/])tsc --noEmit\s*$/;
const LIST_CAP = 50;

/** `file(line,col)` keys for every located error in tsc `--pretty false` output. */
export function diagnosticLocations(output) {
  const keys = new Set();
  for (const line of output.split(/\r?\n/)) {
    const m = DIAGNOSTIC_RE.exec(line);
    if (m) keys.add(`${m[1].replaceAll('\\', '/')}(${m[2]},${m[3]})`);
  }
  return keys;
}

/**
 * The keys one program contributes, each prefixed with the program: a file in
 * two programs (viewer-embed includes the viewer's sources) is checked twice,
 * and a divergence in one of them must not hide behind the other. An error
 * without a position (a missing
 * global type, a config error) gets one key per program. A failed run with no
 * error at all (a crash, an OOM kill) gets a key naming the compiler, so it is
 * always a difference, even when both compilers crash.
 */
export function programKeys(program, compiler, { code, output }) {
  const keys = new Set([...diagnosticLocations(output)].map((loc) => `${program}: ${loc}`));
  if (/^error TS\d+:/m.test(output)) keys.add(`${program}: error without a location`);
  if (code !== 0 && keys.size === 0) keys.add(`${program}: ${compiler} exited ${code} without reporting an error`);
  return keys;
}

/** Locations only one of the two compilers reported, sorted. */
export function compareLocations(a, b) {
  const onlyA = [...a].filter((k) => !b.has(k)).sort();
  const onlyB = [...b].filter((k) => !a.has(k)).sort();
  return { onlyA, onlyB, agree: onlyA.length === 0 && onlyB.length === 0 };
}

function listSection(title, keys) {
  if (keys.length === 0) return [];
  const shown = keys.slice(0, LIST_CAP).map((k) => `- \`${k}\``);
  if (keys.length > LIST_CAP) shown.push(`- ... ${keys.length - LIST_CAP} more`);
  return ['', `**${title}** (${keys.length})`, '', ...shown];
}

/** Markdown report for stdout and `$GITHUB_STEP_SUMMARY`. */
export function renderSummary({ programs, passes: [a, b], diff }) {
  const lines = [
    '## TypeScript 7 shadow typecheck',
    '',
    `${programs} programs, same targets for both compilers. Not a required check.`,
    '',
    '| Compiler | Wall time | Error locations |',
    '| --- | --- | --- |',
    ...[a, b].map((p) => `| ${p.name} | ${(p.ms / 1000).toFixed(1)}s | ${p.keys.size} |`),
    '',
    diff.agree
      ? `Diagnostics agree: ${a.name} and ${b.name} report the same locations.`
      : `Diagnostics differ: ${diff.onlyA.length} only in ${a.name}, ${diff.onlyB.length} only in ${b.name}.`,
    ...listSection(`Only ${a.name}`, diff.onlyA),
    ...listSection(`Only ${b.name}`, diff.onlyB),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Apps typechecked by a plain `tsc --noEmit` on their own tsconfig, plus the
 * `tsc --project` programs of the root `typecheck:tail`.
 */
function appPrograms() {
  const tail = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).scripts['typecheck:tail'];
  const out = [...tail.matchAll(/\btsc --project (\S+)/g)].map((m) => m[1]);
  if ((tail.match(/\btsc\b/g) ?? []).length !== out.length) throw new Error(`typecheck:tail has a tsc step that is not \`tsc --project <config>\`: ${tail}`);
  for (const dir of readdirSync(path.join(REPO_ROOT, 'apps')).sort()) {
    const pkgFile = path.join(REPO_ROOT, 'apps', dir, 'package.json');
    if (!existsSync(pkgFile)) continue;
    const script = JSON.parse(readFileSync(pkgFile, 'utf8')).scripts?.typecheck;
    if (script === undefined) continue;
    // Fail loudly rather than drop an app from the comparison in silence.
    if (!PLAIN_TSC_RE.test(script)) throw new Error(`apps/${dir} typecheck script is not a plain \`tsc --noEmit\`: ${script}`);
    out.push(`apps/${dir}/tsconfig.json`);
  }
  return out;
}

/** TS7's native `tsc`, from its per-platform optional dependency. Throws if absent. */
export function ts7Executable() {
  const name = `@typescript/typescript-${process.platform}-${process.arch}`;
  let platformPackage;
  try {
    const require = createRequire(realpathSync(path.join(REPO_ROOT, 'node_modules', 'typescript-7', 'package.json')));
    platformPackage = require.resolve(`${name}/package.json`);
  } catch (err) {
    throw new Error(`TypeScript 7 (${name}) is not installed; run pnpm install`, { cause: err });
  }
  return path.join(path.dirname(platformPackage), 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc');
}

function compilers() {
  return [
    // The viewer needs ~5 GB of TS6 heap.
    { name: 'TS6', command: process.execPath, args: ['--max-old-space-size=8192', TSC] },
    // TS7 runs 4 checkers per program by default, which took the viewer to 9.7 GB
    // peak RSS; 2 holds it at 8.3 GB (TS6: 6.1 GB). Measured 2026-11-30.
    { name: 'TS7', command: ts7Executable(), args: ['--checkers', '2'] },
  ];
}

function runTsc(compiler, program) {
  const args = [...compiler.args, '-p', program, '--noEmit', '--pretty', 'false'];
  return new Promise((resolve, reject) => {
    const child = spawn(compiler.command, args, { cwd: REPO_ROOT });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

async function runPool(compiler, programs, jobs, keys) {
  let next = 0;
  const worker = async () => {
    while (next < programs.length) {
      const program = programs[next++];
      for (const k of programKeys(program, compiler.name, await runTsc(compiler, program))) keys.add(k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, programs.length) }, worker));
}

/** Apps one at a time (two side by side can exhaust a 16 GB runner), then packages. */
async function runPass(compiler, { apps, packages }) {
  const keys = new Set();
  const started = Date.now();
  await runPool(compiler, apps, 1, keys);
  await runPool(compiler, packages, PACKAGE_JOBS, keys);
  return { name: compiler.name, ms: Date.now() - started, keys };
}

async function main() {
  let toRun, programs;
  try {
    toRun = compilers();
    programs = {
      apps: appPrograms(),
      packages: packageTestPrograms().map((p) => path.relative(REPO_ROOT, p.config).replaceAll('\\', '/')),
    };
  } catch (err) {
    console.error(`typecheck-native-shadow: ${err.message}`);
    return 2;
  }
  if (programs.apps.length === 0 || programs.packages.length === 0) {
    console.error(`typecheck-native-shadow: found ${programs.apps.length} app and ${programs.packages.length} package programs; expected both`);
    return 2;
  }
  const total = programs.apps.length + programs.packages.length;
  const passes = [];
  for (const compiler of toRun) {
    console.log(`typecheck-native-shadow: ${compiler.name} over ${programs.apps.join(', ')} and ${programs.packages.length} package test programs...`);
    passes.push(await runPass(compiler, programs));
  }
  const diff = compareLocations(passes[0].keys, passes[1].keys);
  const summary = renderSummary({ programs: total, passes, diff });
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  return diff.agree ? 0 : 1;
}

if (isMainEntry(import.meta.url)) {
  process.exitCode = await main();
}
