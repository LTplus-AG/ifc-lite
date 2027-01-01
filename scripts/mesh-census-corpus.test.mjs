/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the real `mesh-census-corpus.sh` with a stand-in for the `mesh_census`
 * binary that only reports which model it was given. No fixture is needed: the
 * script reads the committed manifest and never opens a model itself.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./mesh-census-corpus.sh', import.meta.url));
const MANIFEST = new URL('../tests/models/manifest.json', import.meta.url);
/** Catalogued files that are not IFC STEP models, in exact casing: any other ending must be swept. */
const OTHER_KINDS = /\.(3dm|e57|ifcx|ifczip|json|laz|ply|splat|tif|xml|xyz)$/;

/** The models the script hands to its binary, in output order. */
function swept(maxMib) {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-census-'));
  try {
    const bin = join(dir, 'census');
    writeFileSync(bin, '#!/bin/sh\nprintf \'{"model":"%s"}\\n\' "$1"\n');
    chmodSync(bin, 0o755);
    mkdirSync(join(dir, 'models'));
    const out = join(dir, 'out.jsonl');
    execFileSync('bash', [SCRIPT, bin, join(dir, 'models'), out, String(maxMib), '8'], { stdio: 'pipe' });
    return readFileSync(out, 'utf8').trim().split('\n').map((line) => JSON.parse(line).model);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('every catalogued model is swept, whatever the casing of its ending', () => {
  const { files } = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const expected = files.map((f) => f.path).filter((path) => !OTHER_KINDS.test(path));
  assert.ok(expected.some((path) => path.endsWith('.IFC')), 'the catalogue still has a model with an uppercase ending');
  assert.deepEqual(swept(1_000_000), expected);
});

test('the size cap still leaves large models out', () => {
  const { files } = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const small = files.filter((f) => !OTHER_KINDS.test(f.path) && f.size <= 1024 * 1024).map((f) => f.path);
  assert.deepEqual(swept(1), small);
});
