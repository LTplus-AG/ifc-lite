/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readInputList } from '../../../scripts/lib/wasm-build-inputs.mjs';

const GLUE = 'ifc_lite_context.js';
const BINARY = 'ifc_lite_context_bg.wasm';
// Not a dotfile: actions/upload-artifact would drop it from CI's build-output.
const RECORD = 'ifc_lite_context.build.json';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const source = new URL('../src/metadata-wasm/', import.meta.url);
const target = new URL('../dist/metadata-wasm/', import.meta.url);

await mkdir(target, { recursive: true });
for (const name of [GLUE, 'ifc_lite_context.d.ts']) await copyFile(new URL(name, source), new URL(name, target));

if (existsSync(new URL(BINARY, source))) {
  await copyFile(new URL(BINARY, source), new URL(BINARY, target));
  await writeFile(new URL(RECORD, target), `${JSON.stringify(buildRecord())}\n`);
} else if (distIsFromTheseSources()) {
  // CI jobs that receive the finished dist, not src, and build on it.
  console.log('[tiles3d] keeping the context metadata WASM of the finished build: it is from the same sources');
} else {
  // An earlier build's copy would hide the missing source from every check on dist.
  for (const name of [BINARY, RECORD]) await rm(new URL(name, target), { force: true });
}

// CI and Vercel (which sets CI) also run lanes without any engine, and those may
// go without this one. A build that has the geometry engine is a real one: without
// the context WASM it would stay green and ship broken surroundings (#14696).
if (process.env.CI && !existsSync(new URL(BINARY, target))
  && existsSync(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) {
  console.error('[tiles3d] dist has no context metadata WASM although this build has the geometry engine. '
    + 'Install wasm-pack, or run node scripts/fetch-prebuilt-wasm.mjs.');
  process.exit(1);
}

/** What identifies the binary in dist: itself, the glue it fits, and the sources of the checkout that built it. */
function buildRecord() {
  const sha256 = (data) => createHash('sha256').update(data).digest('hex');
  return {
    binary: sha256(readFileSync(new URL(BINARY, target))),
    glue: sha256(readFileSync(new URL(GLUE, target), 'utf8').replaceAll('\r\n', '\n')),
    sources: sourcesHash(),
  };
}

function distIsFromTheseSources() {
  try {
    const recorded = JSON.parse(readFileSync(new URL(RECORD, target), 'utf8'));
    const expected = buildRecord();
    return expected.sources !== null && Object.keys(expected).every((key) => recorded[key] === expected[key]);
  } catch {
    return false;
  }
}

/** Hash of the tracked files the binary is built from, as they are on disk, or null when git cannot list them. */
function sourcesHash() {
  const inputs = [...readInputList(root, { published: true }), 'packages/tiles3d/scripts/build-metadata-wasm.mjs'];
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--', ...inputs], {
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
