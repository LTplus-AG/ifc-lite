/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Install the tiles3d context WASM (built from rust/context) from the published
 * `@ifc-lite/tiles3d`. A checkout without wasm-pack cannot build it, and
 * `@ifc-lite/wasm` does not carry it (#14696). Only the binary is installed: the
 * glue is committed, and wasm-bindgen glue only works with the binary it was
 * generated with, so a published package with other glue is refused.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tarballNameFromPackOutput } from './npm-pack-output.mjs';

const GLUE = 'ifc_lite_context.js';
const BINARY = 'ifc_lite_context_bg.wasm';
const COMMITTED = 'packages/tiles3d/src/metadata-wasm';

/** Returns what happened, for the log. Throws, with nothing installed, when the binary cannot be supplied. */
export function installPrebuiltContextWasm(rootDir, { force = false } = {}) {
  const target = join(rootDir, COMMITTED, BINARY);
  const present = statSync(target, { throwIfNoEntry: false });
  if (!force && present?.isFile() && present.size > 0) return `Context WASM already present at ${target}`;

  const { version } = JSON.parse(readFileSync(join(rootDir, 'packages/tiles3d/package.json'), 'utf8'));
  const spec = `@ifc-lite/tiles3d@${version}`;
  // A directory inside the checkout and relative tar paths: see the tar note in fetch-prebuilt-wasm.mjs.
  const scratch = mkdtempSync(join(rootDir, '.context-wasm-fetch-'));
  try {
    // `shell` on Windows, where npm is npm.cmd. The version is this checkout's own.
    const packed = execFileSync('npm', ['pack', spec, '--json'], {
      cwd: scratch, encoding: 'utf8', shell: process.platform === 'win32',
    });
    execFileSync('tar', ['-xzf', tarballNameFromPackOutput(packed)], { cwd: scratch, stdio: 'inherit' });
    const published = join(scratch, 'package/dist/metadata-wasm');
    const binary = join(published, BINARY);
    if (!existsSync(binary) || statSync(binary).size === 0) throw new Error(`${spec} does not contain ${BINARY}`);
    const lines = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    if (lines(join(published, GLUE)) !== lines(join(rootDir, COMMITTED, GLUE))) {
      throw new Error(`${spec} was built from other sources than this checkout: its ${GLUE} differs from ${COMMITTED}/${GLUE}`);
    }
    mkdirSync(join(rootDir, COMMITTED), { recursive: true });
    copyFileSync(binary, target);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return `Installed the context WASM from ${spec} to ${target}`;
}
