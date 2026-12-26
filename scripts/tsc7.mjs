#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The native TypeScript 7 `tsc` (root dev dep `typescript-7`), the compiler of
 * every typecheck program. Arguments pass through; the exit code comes back.
 *
 * patches/typescript@7.0.2.patch drops TS7's `bin` so root `.bin/tsc` stays
 * TS6 for builds and declaration emit. TS7's launcher refuses to run without
 * that entry, so this starts the native executable itself.
 *
 * Memory, measured on apps/viewer 2026-12-06 (TS6 peaks at 6.2 GB RSS, 89 s):
 * TS7 defaults reach 10.0 GB in 15 s; `--checkers 2` with GOMEMLIMIT=6GiB holds
 * 6.3 GB in 21 s. Two such programs run side by side under turbo, so the
 * defaults would not fit a 16 GB runner. A non-empty GOMEMLIMIT wins.
 *
 * Usage: node scripts/tsc7.mjs -p <tsconfig> [tsc options]
 */

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

/** Environment for TS7 with the default 6GiB Go memory cap unless caller overrides it. */
export function ts7Env(env = process.env) {
  return { ...env, GOMEMLIMIT: env.GOMEMLIMIT || '6GiB' };
}

if (isMainEntry(import.meta.url)) {
  try {
    const result = spawnSync(ts7Executable(), ['--checkers', '2', ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: ts7Env(),
    });
    if (result.error) throw result.error;
    if (result.signal) console.error(`tsc7: TypeScript 7 was killed by ${result.signal}`);
    process.exit(result.status ?? 1);
  } catch (err) {
    console.error(`tsc7: ${err.message}`);
    process.exit(2);
  }
}
