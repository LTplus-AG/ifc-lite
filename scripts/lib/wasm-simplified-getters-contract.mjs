/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * #14200: each `SimplifiedMeshes` column reaches JS by one copy, and the array
 * belongs to JS.
 *
 * A second copy is a clone on the WASM heap, which no returned value shows. So
 * the contract first takes every free block a clone could use. A getter that
 * clones its column then has to grow the WASM memory, and that is visible.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The bundle that carries the demesher (`tools` is an extras feature). */
const EXTRAS = 'packages/wasm/pkg-extras/ifc-lite-extras';
/** Size of the blocks that use up the heap, in bytes. */
const BLOCK = 512;
/** Every column must be this long: `exhaustHeap` can leave a few blocks free. */
const MIN_COLUMN = 4 * BLOCK;
/** One `u8` and one `u32` per element: `levels` and `skippedIds` are the shortest columns. */
const SIMPLIFIED = MIN_COLUMN;
const SKIPPED = MIN_COLUMN / 4;

export async function runSimplifiedGettersContract(test, rootDir) {
  // The query gives this contract its own instance, so the memory it uses up
  // and grows is not the one the other contracts share.
  const extras = await import(`${pathToFileURL(join(rootDir, `${EXTRAS}.js`)).href}?simplified-getters`);
  const wasm = extras.initSync({ module: readFileSync(join(rootDir, `${EXTRAS}_bg.wasm`)) });
  test('SimplifiedMeshes getters copy each column once, into memory JS owns (#14200)', () => {
    checkSimplifiedGetters(extras, wasm);
  });
}

function checkSimplifiedGetters({ IfcAPI, SimplifiedMeshes }, wasm) {
  const { memory } = wasm;
  // wasm-bindgen's allocator export: `(size, align)`. `exhaustHeap` fails if this
  // is ever a function that does not allocate.
  const malloc = wasm.__wbindgen_malloc ?? wasm.__wbindgen_export;
  const api = new IfcAPI();
  try {
    const meshes = simplifyBoxes(api);
    try {
      const columns = Object.entries(Object.getOwnPropertyDescriptors(SimplifiedMeshes.prototype))
        .filter(([name, { get }]) => get && name !== 'skippedReasons') // strings, not a column
        .map(([name]) => name);
      assert.ok(columns.length >= 14, `expected every column getter, found ${columns.join(', ')}`);
      // This first read also lets wasm-bindgen's own handle table reach its size.
      for (const name of columns) {
        const column = meshes[name];
        assert.ok(ArrayBuffer.isView(column), `${name} must be a typed array`);
        assert.ok(column.byteLength >= MIN_COLUMN, `${name} is too short to show a clone: ${column.byteLength} bytes`);
      }

      const views = [], clones = [];
      exhaustHeap(malloc, memory);
      for (const name of columns) {
        let column;
        // One read: a clone leaves free memory behind, where a second would fit.
        if (grew(memory, () => { column = meshes[name]; })) {
          clones.push(name);
          exhaustHeap(malloc, memory);
        }
        if (column.buffer === memory.buffer) views.push(name);
      }
      assert.deepEqual({ views, clones }, { views: [], clones: [] },
        `a column must be copied once, straight into JS memory; views into WASM memory: [${views}]; copied twice: [${clones}]`);
      assert.ok(grew(memory, () => malloc(MIN_COLUMN, 8)),
        'the heap still had space for a clone, so the reads above proved nothing');
    } finally { meshes.free(); }
  } finally { api.free(); }
}

function grew(memory, action) {
  const before = memory.buffer.byteLength;
  action();
  return memory.buffer.byteLength !== before;
}

/**
 * Allocate until at most a few `BLOCK`s are free. Existing free blocks go
 * first, then the allocator grows the memory by a fixed step. The number of
 * blocks one step holds tells when the next step is due.
 */
function exhaustHeap(malloc, memory) {
  const take = () => grew(memory, () => assert.notEqual(malloc(BLOCK, 8), 0, 'out of WASM memory'));
  /** Blocks that fit before the memory grows: never more than the whole memory holds. */
  const untilGrowth = () => {
    const most = memory.buffer.byteLength / BLOCK;
    for (let taken = 0; taken <= most; taken++) if (take()) return taken;
    return assert.fail('the WASM memory never grew: `malloc` does not allocate');
  };
  untilGrowth();
  const perStep = untilGrowth();
  for (let i = 0; i < perStep - 1; i++) assert.equal(take(), false, 'the memory grew earlier than one step');
}

/** `SIMPLIFIED` unit boxes at the bounding-box level, and `SKIPPED` more without a placement. */
function simplifyBoxes(api) {
  const box = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
  const triangles = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ];
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const n = SIMPLIFIED + SKIPPED;
  const repeat = (values) => Array.from({ length: n }, () => values).flat();
  return api.simplifyMeshes(
    Uint32Array.from({ length: n }, (_, i) => i + 1), new Uint8Array(n).fill(5),
    new Float32Array(repeat(box)), new Float32Array(0), new Uint32Array(repeat(triangles)),
    new Uint32Array(n).fill(box.length / 3), new Uint32Array(n).fill(triangles.length),
    new Float64Array(n * 3), new Float64Array(repeat(identity)),
    Uint8Array.from({ length: n }, (_, i) => (i < SIMPLIFIED ? 1 : 0)),
    0, 0, 0, 1, true,
  );
}
