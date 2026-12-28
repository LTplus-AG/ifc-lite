/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14444: a beam cut by two rounded sockets must leave the viewer's
 * prepass/batch producer closed, exactly and at the winding pass's 10 µm
 * merge. The native leg is rust/processing/tests/issue_14444_socketed_beam.rs. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const rootDir = join(packageDir, '..', '..');
const wasmPath = join(packageDir, 'pkg', 'ifc-lite_bg.wasm');
const wasmJsPath = join(packageDir, 'pkg', 'ifc-lite.js');
const fixturePath = join(rootDir, 'rust', 'processing', 'tests', 'fixtures',
  'issue_14444_socketed_beam.ifc');
const BEAM = 15;

/** The cell of the winding pass's 10 µm grid. Rust rounds halves away from zero;
 * `Math.round` rounds them up. `+ 0` makes -0 and 0 one key. */
const windingCell = (v) => Math.sign(v) * Math.round(Math.abs(v) * 1e5) + 0;

/** Edges not used exactly once in each direction, with vertices named by `key`. */
function edgeDefects(mesh, key) {
  const uses = new Map();
  for (let start = 0; start < mesh.indices.length; start += 3) {
    const corners = [0, 1, 2].map((k) => {
      const at = mesh.indices[start + k] * 3;
      return [0, 1, 2].map((axis) => key(mesh.positions[at + axis])).join();
    });
    corners.forEach((from, k) => {
      const to = corners[(k + 1) % 3];
      if (from === to) return;
      const edge = from < to ? `${from}|${to}` : `${to}|${from}`;
      const count = uses.get(edge) ?? [0, 0];
      count[from < to ? 0 : 1] += 1;
      uses.set(edge, count);
    });
  }
  return [...uses.values()].filter(([ahead, back]) => ahead !== 1 || back !== 1).length;
}

it('#14444: socketed beam ends closed through processGeometryBatch', async (t) => {
  if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
    t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
    return;
  }
  const { initSync, IfcAPI } = await import(wasmJsPath);
  const { parseMeshesViaPrePass } = await import(join(rootDir, 'scripts', 'lib', 'mesh-via-prepass.mjs'));
  initSync({ module: readFileSync(wasmPath) });
  const api = new IfcAPI();
  try {
    const result = parseMeshesViaPrePass(api, readFileSync(fixturePath, 'utf8'));
    let beams = 0;
    for (let index = 0; index < result.length; index++) {
      const mesh = result.get(index);
      if (!mesh || mesh.expressId !== BEAM) continue;
      beams++;
      assert.ok(mesh.indices.length > 0, 'the beam has triangles');
      assert.equal(edgeDefects(mesh, (v) => v + 0), 0, 'unmatched or repeated edges');
      assert.equal(edgeDefects(mesh, windingCell), 0, 'edge defects at the 10 µm merge');
    }
    assert.equal(beams, 1, 'one beam mesh');
  } finally {
    api.free();
  }
});
