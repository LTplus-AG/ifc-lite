#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript 7 shadow typecheck: run the repo's TS6 `tsc` and the native TS7
 * `tsc` (root dev dep `typescript-7`) over the same programs and compare.
 *
 * Programs: every app whose `typecheck` script is a plain `tsc --noEmit`
 * (viewer, viewer-embed, the *-service apps), plus every package test program
 * `typecheck-tests.mjs` generates. Both compilers need the built dists, as the
 * required Typecheck lane does.
 *
 * A diagnostic is keyed by `file(line,col)` only. TS7 renames some error codes
 * and rewords messages, so neither is compared. The run fails only when a
 * location is reported by one compiler and not the other. Wall time per
 * compiler goes to stdout and, in CI, the job summary.
 *
 * Nothing here changes what ships: the required typecheck and every build
 * still use TS6. This lane exists to show when TS7 agrees.
 *
 * Usage: node scripts/typecheck-native-shadow.mjs [--jobs N] [--checkers N]
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { writeTestProgram } from './typecheck-tests.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPILERS = [
  { name: 'TS6', bin: path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc') },
  { name: 'TS7', bin: path.join(REPO_ROOT, 'node_modules', 'typescript-7', 'bin', 'tsc') },
];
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
 * The keys one program contributes. A failed run with no located error (a
 * crash, a config error without a position) still gets a key, so it cannot
 * read as agreement with a clean run.
 */
export function programKeys(program, { code, output }) {
  const keys = diagnosticLocations(output);
  if (code !== 0 && keys.size === 0) keys.add(`${program}: failed without a located error`);
  return keys;
}

/** Locations only one of the two compilers reported, sorted. */
export function compareLocations(a, b) {
  return {
    onlyA: [...a].filter((k) => !b.has(k)).sort(),
    onlyB: [...b].filter((k) => !a.has(k)).sort(),
  };
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function listSection(title, keys) {
  if (keys.length === 0) return [];
  const shown = keys.slice(0, LIST_CAP).map((k) => `- \`${k}\``);
  if (keys.length > LIST_CAP) shown.push(`- ... ${keys.length - LIST_CAP} more`);
  return ['', `**${title}** (${keys.length})`, '', ...shown];
}

/** Markdown report for stdout and `$GITHUB_STEP_SUMMARY`. */
export function renderSummary({ programs, passes, diff }) {
  const [a, b] = passes;
  const lines = [
    '## TypeScript 7 shadow typecheck',
    '',
    `${programs} programs, same targets for both compilers. Not a required check.`,
    '',
    '| Compiler | Wall time | Error locations |',
    '| --- | --- | --- |',
    ...passes.map((p) => `| ${p.name} | ${formatSeconds(p.ms)} | ${p.keys.size} |`),
    '',
    diff.onlyA.length + diff.onlyB.length === 0
      ? `Diagnostics agree: ${a.name} and ${b.name} report the same locations.`
      : `Diagnostics differ: ${diff.onlyA.length} only in ${a.name}, ${diff.onlyB.length} only in ${b.name}.`,
    ...listSection(`Only ${a.name}`, diff.onlyA),
    ...listSection(`Only ${b.name}`, diff.onlyB),
  ];
  return `${lines.join('\n')}\n`;
}

/** Apps typechecked by a plain `tsc --noEmit` on their own tsconfig. */
function appPrograms() {
  const out = [];
  for (const dir of readdirSync(path.join(REPO_ROOT, 'apps')).sort()) {
    const pkgFile = path.join(REPO_ROOT, 'apps', dir, 'package.json');
    if (!existsSync(pkgFile)) continue;
    const script = JSON.parse(readFileSync(pkgFile, 'utf8')).scripts?.typecheck ?? '';
    if (PLAIN_TSC_RE.test(script)) out.push(`apps/${dir}/tsconfig.json`);
  }
  return out;
}

/** The generated test program of every package `typecheck-tests.mjs --all` checks. */
function packagePrograms() {
  const out = [];
  for (const dir of readdirSync(path.join(REPO_ROOT, 'packages')).sort()) {
    const pkgDir = path.join(REPO_ROOT, 'packages', dir);
    if (!existsSync(path.join(pkgDir, 'package.json'))) continue;
    const script = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).scripts?.typecheck ?? '';
    if (!script.includes('typecheck-tests.mjs')) continue;
    const program = writeTestProgram(pkgDir);
    if (program) out.push(path.relative(REPO_ROOT, program.config).replaceAll('\\', '/'));
  }
  return out;
}

function runTsc(bin, args) {
  return new Promise((resolve, reject) => {
    // The viewer program needs ~4.8 GB of TS6 heap; the flag is inert for TS7,
    // whose `tsc` is a thin launcher for a native binary.
    const child = spawn(process.execPath, ['--max-old-space-size=8192', bin, ...args], { cwd: REPO_ROOT });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

async function runPool(compiler, programs, jobs, extraArgs, keys) {
  let next = 0;
  const worker = async () => {
    while (next < programs.length) {
      const program = programs[next++];
      const result = await runTsc(compiler.bin, ['-p', program, '--noEmit', '--pretty', 'false', ...extraArgs]);
      for (const k of programKeys(program, result)) keys.add(k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, programs.length) }, worker));
}

/**
 * Apps one at a time, then packages `jobs` at a time. The viewer program alone
 * peaks at 6.1 GB RSS under TS6 and 8.3 GB under TS7 with 2 checkers
 * (measured 2026-11-30), so two apps side by side can exhaust a 16 GB runner.
 */
async function runPass(compiler, { apps, packages }, { jobs, extraArgs }) {
  const keys = new Set();
  const started = Date.now();
  await runPool(compiler, apps, 1, extraArgs, keys);
  await runPool(compiler, packages, jobs, extraArgs, keys);
  return { name: compiler.name, ms: Date.now() - started, keys };
}

async function main() {
  const { values } = parseArgs({
    options: {
      jobs: { type: 'string', default: '2' },
      // TS7 runs this many type checkers per program. Its default of 4 took the
      // viewer program to 9.7 GB peak RSS; 2 holds it at 8.3 GB.
      checkers: { type: 'string', default: '2' },
    },
  });
  const jobs = Number(values.jobs);
  const checkers = Number(values.checkers);
  if (!Number.isInteger(jobs) || jobs < 1 || !Number.isInteger(checkers) || checkers < 1) {
    console.error('typecheck-native-shadow: --jobs and --checkers take a positive integer');
    return 2;
  }
  for (const c of COMPILERS) {
    if (!existsSync(c.bin)) {
      console.error(`typecheck-native-shadow: ${c.name} not installed at ${path.relative(REPO_ROOT, c.bin)}; run pnpm install`);
      return 2;
    }
  }
  const programs = { apps: appPrograms(), packages: packagePrograms() };
  const total = programs.apps.length + programs.packages.length;
  if (programs.apps.length === 0 || programs.packages.length === 0) {
    console.error(`typecheck-native-shadow: found ${programs.apps.length} app and ${programs.packages.length} package programs; expected both`);
    return 2;
  }
  const passes = [];
  for (const compiler of COMPILERS) {
    const extraArgs = compiler.name === 'TS7' ? ['--checkers', String(checkers)] : [];
    console.log(`typecheck-native-shadow: ${compiler.name} over ${total} programs (${programs.apps.join(', ')} and ${programs.packages.length} package test programs)...`);
    passes.push(await runPass(compiler, programs, { jobs, extraArgs }));
  }
  const diff = compareLocations(passes[0].keys, passes[1].keys);
  const summary = renderSummary({ programs: total, passes, diff });
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  return diff.onlyA.length + diff.onlyB.length === 0 ? 0 : 1;
}

if (isMainEntry(import.meta.url)) {
  process.exitCode = await main();
}
