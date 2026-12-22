/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A caught host throw must not strand an externref table slot. wasm-bindgen's
// `catch` import that returns a JsValue leaks the slot of its discarded return
// when JS throws, so the engine's host calls go through
// rust/wasm-bindings/src/js_catch.rs. A freed slot is set to null, so the count
// of non-null table entries is the live count plus a constant for the
// reserved slots. rust/diff-wasm has its own gate (test:diff-decode-leaks).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const rootDir = join(packageDir, '..', '..');
const bundles = [['engine', 'pkg'], ['retained engine', 'pkg-retained']];
const ifc = new TextEncoder().encode([
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);", 'ENDSEC;', 'END-ISO-10303-21;', '',
].join('\n'));

function live(table) {
  let count = 0;
  for (let i = 0; i < table.length; i++) if (table.get(i) !== null) count++;
  return count;
}

// Warm one-time caches first, then every throw must leave the count unchanged.
function assertNoLeak(table, label, run) {
  for (let i = 0; i < 4; i++) run();
  const baseline = live(table);
  for (let i = 0; i < 32; i++) {
    run();
    assert.equal(live(table), baseline, `${label}: iteration ${i} stranded an externref slot`);
  }
}

function throwsOriginal(call, raised, label) {
  assert.throws(call, error => error === raised, label);
}

for (const [name, dir] of bundles) {
  const js = join(packageDir, dir, 'ifc-lite.js');
  const wasmPath = join(packageDir, dir, 'ifc-lite_bg.wasm');
  describe(`${name} caught host throws`, { skip: !existsSync(wasmPath) && `${dir} not built` }, () => {
    let wasm, table, api;
    const load = async () => {
      if (wasm) return;
      wasm = await import(pathToFileURL(js).href);
      table = wasm.initSync({ module: readFileSync(wasmPath) }).__wbindgen_externrefs;
      assert.ok(table instanceof WebAssembly.Table, 'externref glue exposes its table');
      api = new wasm.IfcAPI();
    };

    it('a throwing frame getter (Reflect.get) releases its slot', async () => {
      await load();
      const raised = new Error('frame getter');
      const frame = { get x() { throw raised; }, y: 0, z: 0, needsShift: false };
      assertNoLeak(table, 'parseAlignmentLinesInFrame', () =>
        throwsOriginal(() => api.parseAlignmentLinesInFrame('', frame), raised, 'frame getter error'));
    });

    it('a throwing prepass callback (Function.call) releases its slot', async () => {
      await load();
      const raised = new Error('event callback');
      assertNoLeak(table, 'buildPrePassStreaming', () =>
        throwsOriginal(() => api.buildPrePassStreaming(ifc, () => { throw raised; }, 64, undefined, false),
          raised, 'callback error'));
    });

    it('a throwing geometry progress callback (Function.call) releases its slot', async () => {
      await load();
      const { parseMeshesViaPrePass } = await import(pathToFileURL(join(rootDir, 'scripts', 'lib', 'mesh-via-prepass.mjs')).href);
      const content = readFileSync(join(rootDir, 'rust', 'geometry', 'tests', 'fixtures', 'issue_4560_wall_roof_polygonal_cutters.ifc'), 'utf8');
      const warn = console.warn;
      console.warn = () => {}; // the engine logs each caught callback error
      try {
        // Installing a callback resets its rate limit, so each batch reports once.
        // The fixture meshes in one batch, so every run calls the callback once.
        assertNoLeak(table, 'setGeometryProgressCallback', () => {
          let calls = 0;
          wasm.setGeometryProgressCallback(() => { calls++; throw new Error('progress'); });
          const engine = new wasm.IfcAPI();
          try {
            parseMeshesViaPrePass(engine, content);
          } finally {
            engine.free();
            wasm.setGeometryProgressCallback(undefined);
          }
          assert.equal(calls, 1, 'the batch invoked the throwing callback');
        });
      } finally {
        console.warn = warn;
      }
    });

    it('successful calls release their slots', async () => {
      await load();
      const frame = { x: 1, y: 2, z: 3, needsShift: true };
      assertNoLeak(table, 'parseAlignmentLinesInFrame ok', () => api.parseAlignmentLinesInFrame('', frame));
      assertNoLeak(table, 'buildPrePassStreaming ok', () => api.buildPrePassStreaming(ifc, () => {}, 64, undefined, false));
    });

    if (dir !== 'pkg-retained') return;

    // encodeInstancedShard reads sequence fields through rust/wasm-bindings/src/js_sequence.rs,
    // not serde-wasm-bindgen's js_sys::try_iter. It throws its errors as strings
    // (`JsValue::from_str(&e.to_string())`, unchanged here), so the patterns below
    // match that text, whose `Error: ` prefix comes from the error's Display.
    const mesh = fields => ({ expressId: 1, ifcType: 'IfcBeam', color: [1, 0, 0, 1],
      positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
      indices: Uint32Array.of(0, 1, 2), origin: [0, 0, 0],
      worldFromObject: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1), ...fields });
    const encode = input => wasm.encodeInstancedShard([input], ['1'.repeat(64)], Float64Array.of(0, 0, 0));
    const stepsReturning = step => ({ [Symbol.iterator]() { return { next: step }; } });

    it('a throwing or malformed sequence iterator releases its slot at get, call, next and step', async () => {
      await load();
      const raised = new Error('iterator');
      const cases = {
        get: [{ get [Symbol.iterator]() { throw raised; } }, /^Error: iterator$/],
        call: [{ [Symbol.iterator]() { throw raised; } }, /^Error: iterator$/],
        next: [stepsReturning(() => { throw raised; }), /^Error: iterator$/],
        // A next() result that is not an object fails reading `done`, as js-sys's
        // getter did, but is now caught instead of unwinding through wasm.
        'null step': [stepsReturning(() => null), /^TypeError: /],
        // As in serde-wasm-bindgen 0.6.5: a primitive step reads `done` and
        // `value` as undefined, so the element is deserialized and rejected.
        'primitive step': [stepsReturning(() => 1), /^Error: invalid type: unit value, expected f32$/],
      };
      for (const [where, [positions, expected]] of Object.entries(cases)) {
        assertNoLeak(table, `encodeInstancedShard ${where}`, () =>
          assert.throws(() => encode(mesh({ positions })), expected, where));
      }
    });

    it('sequence fields still accept arrays, typed arrays and any iterable', async () => {
      await load();
      const expected = encode(mesh({}));
      function* values(items) { yield* items; }
      const forever = function* () { for (;;) yield 1; };
      for (const [label, fields] of Object.entries({
        arrays: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], worldFromObject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
        generators: { positions: values([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: values([0, 1, 0, 0, 1, 0, 0, 1, 0]) },
        set: { indices: new Set([0, 1, 2]), origin: new Float64Array(3) },
        // As before, an iterator-backed tuple reads only its length.
        'unbounded tuple iterator': { color: (function* () { yield* [1, 0, 0, 1]; yield* forever(); })() },
      })) {
        assert.deepEqual(encode(mesh(fields)), expected, label);
      }
      const withoutOrigin = mesh({});
      delete withoutOrigin.origin;
      assert.deepEqual(encode(withoutOrigin), expected, 'absent origin defaults');
      assert.throws(() => encode(mesh({ indices: new ArrayBuffer(4) })), /invalid type: byte array, expected a sequence/);
      assert.throws(() => encode(mesh({ positions: {} })), /invalid type: JsValue\(Object\(\{\}\)\), expected a sequence/);
      assert.throws(() => encode(mesh({ color: values([1, 0]) })), /invalid length 2, expected an array of length 4/);
      assert.throws(() => encode(mesh({ indices: values([0, 'x', 2]) })), /invalid type: string "x", expected u32/);
    });

    // Typed arrays are copied by their internal length. The property here
    // answers with the true length and counts how often it is read.
    const ownLength = (array, reads) => Object.defineProperty(array, 'length', {
      get() { reads.count++; return array.byteLength / array.BYTES_PER_ELEMENT; },
    });

    it('a rejected byte array is copied by its internal length', async () => {
      await load();
      const reads = { count: 0 };
      const bytes = ownLength(new Uint8Array(8), reads);
      // Not iterable, so the reader reports it as bytes.
      Object.defineProperty(bytes, Symbol.iterator, { value: undefined });
      assert.throws(() => encode(mesh({ positions: bytes })), /invalid type: byte array, expected a sequence/);
      assert.equal(reads.count, 0);
    });

    it('a retained run copies its ids by their internal length', async () => {
      await load();
      const reads = { count: 0 };
      const ids = ownLength(Uint32Array.of(1, 2), reads);
      const stop = new Error('options were read');
      const session = new wasm.RetainedModelSession();
      try {
        // The first event follows the options and precedes any kernel worker.
        await assert.rejects(session.run(ifc, { detail: 'view', ids }, () => { throw stop; }), error => error === stop);
      } finally {
        session.free();
      }
      assert.equal(reads.count, 0);
    });
  });
}
