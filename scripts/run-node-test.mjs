#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared launcher for `node --test` and `tsx --test` scripts under nested
 * cgroup v2 CPU limits (#15207).
 *
 * Usage:
 *   node ../../scripts/run-node-test.mjs tsx --test src/*.test.ts
 *   node ../../scripts/run-node-test.mjs node --experimental-strip-types --test test/*.test.mjs
 *
 * TODO(remove-by: every Node version in package.json#engines bundles that libuv fix, louistrue)
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { buildNodeTestArgs } from './lib/node-test-workers.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function resolveTsxFrom(dir) {
  const manifest = join(dir, 'node_modules', 'tsx', 'package.json');
  if (!existsSync(manifest)) return null;
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const target = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsx;
  return typeof target === 'string' ? join(dirname(manifest), target) : null;
}

/** Resolve the `node` or `tsx` invocation without going through a shell. */
export function resolveTestRunner(runner, cwd = process.cwd(), repoRoot = REPO_ROOT) {
  if (runner === 'node') return { bin: process.execPath, prefix: [] };
  if (runner !== 'tsx') {
    throw new Error(`run-node-test: unsupported runner ${JSON.stringify(runner)} (expected "node" or "tsx")`);
  }
  const stop = resolve(repoRoot);
  let dir = resolve(cwd);
  for (;;) {
    const cli = resolveTsxFrom(dir);
    if (cli) return { bin: process.execPath, prefix: [cli] };
    const parent = dirname(dir);
    if (dir === stop || parent === dir) break;
    dir = parent;
  }
  const rootCli = resolveTsxFrom(stop);
  if (rootCli) return { bin: process.execPath, prefix: [rootCli] };
  throw new Error(`run-node-test: could not locate tsx from ${cwd} or ${stop} (run pnpm install)`);
}

/** Run `runner` with `rawArgs`, capping `--test-concurrency` only under a tighter nested cgroup limit. */
export function runNodeTest(
  runner,
  rawArgs,
  { cwd = process.cwd(), repoRoot = REPO_ROOT, env = process.env, ...concurrencyOptions } = {},
) {
  const { bin, prefix } = resolveTestRunner(runner, cwd, repoRoot);
  const args = [...prefix, ...buildNodeTestArgs(rawArgs, concurrencyOptions)];
  return new Promise((accept, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: 'inherit' });
    const forward = (signal) => {
      if (child.pid !== undefined) child.kill(signal);
    };
    const onSigint = () => forward('SIGINT');
    const onSigterm = () => forward('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    const cleanup = () => {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    };
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('exit', (code, signal) => {
      cleanup();
      if (code !== null) return accept(code);
      const sigNum = signal ? osConstants.signals[signal] : undefined;
      accept(typeof sigNum === 'number' ? 128 + sigNum : 1);
    });
  });
}

if (isMainEntry(import.meta.url)) {
  const [runner, ...rawArgs] = process.argv.slice(2);
  if (!runner) {
    console.error('Usage: node scripts/run-node-test.mjs <node|tsx> [args...]');
    process.exitCode = 1;
  } else {
    try {
      process.exitCode = await runNodeTest(runner, rawArgs);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
