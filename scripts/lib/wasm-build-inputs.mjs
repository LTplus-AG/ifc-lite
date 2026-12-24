/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one parser of scripts/wasm-build-inputs.txt, shared by the WASM build
 * cache key (scripts/ci-wasm-cache.mjs) and, through its `published-paths`
 * subcommand, the prebuilt-eligibility probes. Also the record that says which
 * of those sources a tiles3d context WASM was built from.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const INPUTS_FILE = 'scripts/wasm-build-inputs.txt';
const CACHE_ONLY = 'cache-only:';

/**
 * Entries of the input list. A `cache-only:` entry feeds only outputs the
 * published npm bundle does not contain (the probe bundle, opt-in bundles),
 * so it keys the cache but not the prebuilt-eligibility probes.
 */
export function parseInputEntries(text) {
  const entries = [];
  for (const raw of text.split('\n')) {
    let line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const cacheOnly = line.startsWith(CACHE_ONLY);
    if (cacheOnly) line = line.slice(CACHE_ONLY.length);
    if (!line || /\s/.test(line) || line.startsWith('/') || line.split('/').includes('..')) {
      throw new Error(`${INPUTS_FILE}: '${raw.trim()}' is not a repo-relative path`);
    }
    entries.push({ path: line, cacheOnly });
  }
  if (entries.length === 0) throw new Error(`${INPUTS_FILE} lists no paths`);
  return entries;
}

/** Every listed path, or with `published` only those the npm bundle depends on. */
export function readInputList(cwd, { published = false } = {}) {
  const entries = parseInputEntries(readFileSync(join(cwd, INPUTS_FILE), 'utf-8'));
  const paths = entries.filter((entry) => !(published && entry.cacheOnly)).map((entry) => entry.path);
  if (paths.length === 0) throw new Error(`${INPUTS_FILE} lists no path the published bundle depends on`);
  return paths;
}

const CONTEXT_BINARY = 'ifc_lite_context_bg.wasm';
const CONTEXT_GLUE = 'ifc_lite_context.js';
// Not a dotfile: actions/upload-artifact would drop it from CI's build-output.
export const CONTEXT_RECORD = 'ifc_lite_context.build.json';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** The tracked paths the published context WASM is built from. */
export function contextInputs(root) {
  return [...readInputList(root, { published: true }), 'packages/tiles3d/scripts/build-metadata-wasm.mjs'];
}

/** Hash of the tracked files the context WASM is built from, as they are on disk, or null when git cannot list them. */
export function contextSourcesHash(root) {
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--', ...contextInputs(root)], {
      cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\0').filter(Boolean).sort();
  } catch {
    return null;
  }
  const hash = createHash('sha256');
  for (const file of files) {
    const path = join(root, file);
    hash.update(`${file}\0`);
    // A file deleted from the work tree is still listed.
    if (existsSync(path)) hash.update(createHash('sha256').update(readFileSync(path)).digest());
  }
  return hash.digest('hex');
}

/** What identifies a context binary: itself and the glue it fits (without the CRLF a Windows checkout may add). */
function contextIdentity(directory, binary = join(directory, CONTEXT_BINARY)) {
  return {
    binary: sha256(readFileSync(binary)),
    glue: sha256(readFileSync(join(directory, CONTEXT_GLUE), 'utf8').replaceAll('\r\n', '\n')),
  };
}

/**
 * Record beside a context binary the hash of the sources it was built from, or null when that is not known.
 * Only what made or fetched the binary knows it; a later step may only carry it on (#14865).
 */
export function writeContextRecord(directory, sources, binary) {
  writeFileSync(join(directory, CONTEXT_RECORD), `${JSON.stringify({ ...contextIdentity(directory, binary), sources })}\n`);
}

/** The recorded sources of the binary and glue that are there now, or null when no record vouches for both. */
export function recordedContextSources(directory) {
  try {
    const recorded = JSON.parse(readFileSync(join(directory, CONTEXT_RECORD), 'utf8'));
    const actual = contextIdentity(directory);
    return recorded.binary === actual.binary && recorded.glue === actual.glue ? recorded.sources ?? null : null;
  } catch {
    return null;
  }
}
