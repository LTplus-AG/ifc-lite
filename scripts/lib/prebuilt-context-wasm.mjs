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
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tarballNameFromPackOutput } from './npm-pack-output.mjs';

const GLUE = 'ifc_lite_context.js';
const BINARY = 'ifc_lite_context_bg.wasm';
const COMMITTED = 'packages/tiles3d/src/metadata-wasm';
// Beside the binary: the release this script installed, the binary's SHA-256 and that of the glue it fits. Git ignores it.
const RECORD = '.prebuilt.json';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
/** Text without the CRLF a Windows checkout may add. */
const lines = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

/** The binary on disk is the one an earlier run installed from this release, for the glue that is there now. */
function isInstalledFrom(spec, target) {
  try {
    const record = JSON.parse(readFileSync(join(target, RECORD), 'utf8'));
    return record.spec === spec && record.sha256 === sha256(readFileSync(join(target, BINARY)))
      && record.glueSha256 === sha256(lines(join(target, GLUE)));
  } catch {
    return false;
  }
}

/**
 * Returns what happened, for the log. Throws, with the disk unchanged, when the binary cannot be supplied.
 * A binary without a matching record (an older release, a broken copy, a source build) is replaced.
 */
export function installPrebuiltContextWasm(rootDir, { force = false } = {}) {
  const directory = join(rootDir, COMMITTED);
  const target = join(directory, BINARY);
  const { version } = JSON.parse(readFileSync(join(rootDir, 'packages/tiles3d/package.json'), 'utf8'));
  const spec = `@ifc-lite/tiles3d@${version}`;
  if (!force && isInstalledFrom(spec, directory)) return `Context WASM from ${spec} already present at ${target}`;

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
    const glue = lines(join(published, GLUE));
    if (glue !== lines(join(directory, GLUE))) {
      throw new Error(`${spec} was built from other sources than this checkout: its ${GLUE} differs from ${COMMITTED}/${GLUE}`);
    }
    mkdirSync(directory, { recursive: true });
    // Copy, record, then rename: an interrupted run leaves neither a partial binary under the real
    // name nor a new one without a record. A record without its binary only causes another fetch.
    const incoming = join(directory, `.${BINARY}.incoming`);
    try {
      copyFileSync(binary, incoming);
      const record = { spec, sha256: sha256(readFileSync(incoming)), glueSha256: sha256(glue) };
      writeFileSync(join(directory, RECORD), `${JSON.stringify(record)}\n`);
      renameSync(incoming, target);
    } finally {
      rmSync(incoming, { force: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return `Installed the context WASM from ${spec} to ${target}`;
}
