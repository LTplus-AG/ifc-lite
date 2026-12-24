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

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tarballNameFromPackOutput } from './npm-pack-output.mjs';
import { contextInputs, contextSourcesHash, writeContextRecord } from './wasm-build-inputs.mjs';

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
 * Whether the tracked files under `paths`, as they are on disk, equal the release tag `spec`: true, false,
 * or null when that cannot be told (no git checkout, or no such tag). Without `fetchTag` only a tag that is
 * already here counts; with it, a missing one is fetched from origin.
 */
export function matchesRelease(rootDir, spec, paths, { fetchTag = true } = {}) {
  const git = (...args) => spawnSync('git', args, {
    cwd: rootDir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const prefix = git('rev-parse', '--show-prefix');
  if (prefix.status !== 0 || prefix.stdout.trim() !== '') return null;
  const tag = `refs/tags/${spec}`;
  if (fetchTag && git('rev-parse', '-q', '--verify', `${tag}^{commit}`).status !== 0) {
    // A depth would cut the history of a full clone.
    const depth = git('rev-parse', '--is-shallow-repository').stdout.trim() === 'true' ? ['--depth=1'] : [];
    git('fetch', '--no-tags', ...depth, 'origin', `+${tag}:${tag}`);
  }
  const { status } = git('diff', '--quiet', tag, '--', ...paths);
  return status === 0 ? true : status === 1 ? false : null;
}

/** Say when a prebuilt file does not stand for this checkout: whatever runs on it tests the release (#14865). */
export function warnUnlessRelease(matches, spec, what) {
  if (matches === true) return;
  console.warn(matches === false
    ? `Warning: this checkout's ${what} sources differ from ${spec}. The prebuilt ${what} WASM is the release's and does not contain those changes; build from source to use them.`
    : `Warning: could not compare this checkout's ${what} sources with ${spec}. The prebuilt ${what} WASM may not contain their changes.`);
}

/** Compare, warn, and return the sources hash the release's binary may be recorded with, or null. */
function releasedSources(rootDir, spec, options) {
  let matches = null;
  try {
    matches = matchesRelease(rootDir, spec, contextInputs(rootDir), options);
  } catch { /* An unreadable input list leaves it unknown. */ }
  warnUnlessRelease(matches, spec, 'tiles3d context');
  return matches ? contextSourcesHash(rootDir) : null;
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
  if (!force && isInstalledFrom(spec, directory)) {
    // Unless they are provably the release's, an earlier record knows more than this run does.
    // Nothing is downloaded here, so nothing may wait for the network either.
    const sources = releasedSources(rootDir, spec, { fetchTag: false });
    if (sources !== null) writeContextRecord(directory, sources);
    return `Context WASM from ${spec} already present at ${target}`;
  }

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
      writeContextRecord(directory, releasedSources(rootDir, spec), incoming);
      renameSync(incoming, target);
    } finally {
      rmSync(incoming, { force: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return `Installed the context WASM from ${spec} to ${target}`;
}
