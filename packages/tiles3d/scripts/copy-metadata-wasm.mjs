/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CONTEXT_RECORD, contextSourcesHash, recordedContextSources, writeContextRecord } from '../../../scripts/lib/wasm-build-inputs.mjs';

const GLUE = 'ifc_lite_context.js';
const BINARY = 'ifc_lite_context_bg.wasm';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const source = new URL('../src/metadata-wasm/', import.meta.url);
const target = new URL('../dist/metadata-wasm/', import.meta.url);

await mkdir(target, { recursive: true });
for (const name of [GLUE, 'ifc_lite_context.d.ts']) await copyFile(new URL(name, source), new URL(name, target));

if (existsSync(new URL(BINARY, source))) {
  await copyFile(new URL(BINARY, source), new URL(BINARY, target));
  // Whoever made the binary recorded its sources. Today's may be others: without wasm-pack an old binary stays (#14865).
  const sources = recordedContextSources(fileURLToPath(source));
  writeContextRecord(fileURLToPath(target), sources);
  if (sources === null) {
    console.warn('[tiles3d] nothing records which sources the context metadata WASM on disk was built from; it may be out of date');
  } else if (sources !== contextSourcesHash(root)) {
    console.warn('[tiles3d] the context metadata WASM on disk was built from other sources than this checkout has. '
      + 'Install wasm-pack and build again to update it.');
  }
} else if (distIsFromTheseSources()) {
  // CI jobs that receive the finished dist, not src, and build on it.
  console.log('[tiles3d] keeping the context metadata WASM of the finished build: it is from the same sources');
} else {
  // An earlier build's copy would hide the missing source from every check on dist.
  for (const name of [BINARY, CONTEXT_RECORD]) await rm(new URL(name, target), { force: true });
}

const isNonEmptyFile = (url) => {
  const info = statSync(url, { throwIfNoEntry: false });
  return Boolean(info?.isFile() && info.size > 0);
};
const binaryPresent = isNonEmptyFile(new URL(BINARY, target));
const gluePresent = isNonEmptyFile(new URL(GLUE, target));

// Runtime-requiring builds (Vercel deploys, fresh WASM builds) must fail closed
// when the context WASM or its JS glue is missing/empty so Turbo never caches an
// incomplete dist/ (#15978).
if ((process.env.IFC_LITE_REQUIRE_WASM_RUNTIME === '1' || process.env.IFC_LITE_REQUIRE_FRESH_WASM === '1')
  && (!binaryPresent || !gluePresent)) {
  const missing = [
    !binaryPresent ? `dist/metadata-wasm/${BINARY}` : null,
    !gluePresent ? `dist/metadata-wasm/${GLUE}` : null,
  ].filter(Boolean);
  console.error(`[tiles3d] dist is missing or has empty context metadata runtime asset(s) (${missing.join(', ')}) `
    + 'and this build requires the WASM runtime (IFC_LITE_REQUIRE_WASM_RUNTIME=1 / IFC_LITE_REQUIRE_FRESH_WASM=1). '
    + 'Install wasm-pack, or run node scripts/fetch-prebuilt-wasm.mjs.');
  process.exit(1);
}

// CI and Vercel (which sets CI) also run lanes without any engine, and those may
// go without this one. A build that has the geometry engine is a real one: without
// the context WASM it would stay green and ship broken surroundings (#14696).
if (process.env.CI && !binaryPresent
  && existsSync(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) {
  console.error('[tiles3d] dist has no context metadata WASM although this build has the geometry engine. '
    + 'Install wasm-pack, or run node scripts/fetch-prebuilt-wasm.mjs.');
  process.exit(1);
}

function distIsFromTheseSources() {
  const recorded = recordedContextSources(fileURLToPath(target));
  return recorded !== null && recorded === contextSourcesHash(root);
}
