// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const dir = process.argv[2];
mkdirSync(dir, { recursive: true });
// Invalidate the previous run before linking any local module, including generated bindings.
rmSync(dir + '/result.json', { force: true });
const { fixture, edit, restore, paths, key } = await import('../../apps/viewer/src/lib/product/pair.ts');
const { initSync, evaluate } = await import('../../apps/viewer/src/product-engine/product_edit.js');
const { parseIfcx, parseFederatedIfcx } = await import('../../packages/ifcx/dist/index.js');
const wasm = readFileSync('apps/viewer/src/product-engine/product_edit_bg.wasm');
initSync({ module: wasm });
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const hashes: Record<string, string> = {};
function save(name: string, file: string) {
  writeFileSync(dir + '/' + name, file);
  hashes[name] = sha(file);
}
const native = (input: string) =>
  execFileSync('tools/product-edit/target/debug/product-edit', { input, encoding: 'utf8' }).trim();
const expected = [
  'default', 'explicit-four', 'edit-five', 'type-equal', 'type-different',
  'below-min', 'above-max', 'fractional', 'closed-gap', 'warning-two',
  'missing-edge', 'override-ref',
];
const attempted: string[] = [];
const completed: string[] = [];
function check<T>(id: string, run: () => T): T {
  assert.ok(!attempted.includes(id) && expected.includes(id), id);
  attempted.push(id);
  try {
    const result = run();
    completed.push(id);
    return result;
  } catch (cause) {
    throw new Error(`Product case ${id} failed`, { cause });
  }
}

let comparisons = 0;
const engine = (s: string) => {
  const got = evaluate(s);
  const reference = native(s);
  assert.equal(got === reference, true, 'Native / Wasm result mismatch');
  comparisons++;
  return got;
};
const make = fixture(engine);
const base = check('default', () => make.build({}));
assert.equal(base.results.A.body.path, base.results.B.body.path);
// Both targets once rounded this down to 0.12 in their shared JSON conversion.
assert.equal(base.results.A.presentation.derived.gap, 0.12000000000000001);
assert.equal(base.results.A.presentation.derived.mass, 47.283199999999994);
const explicit = check('explicit-four', () => make.build({ A: 4 }));
assert.notEqual(explicit.results.A.stamp.inputsHash, base.results.A.stamp.inputsHash);
assert.equal(explicit.results.A.stamp.sourceHash, base.results.A.stamp.sourceHash);
const { next, delta } = check('edit-five', () => edit(make, base, 'A', 5));
assert.deepEqual(next.results.B, base.results.B);
assert.notEqual(next.results.A.body.path, base.results.A.body.path);
assert.equal(restore(make, [base.file, delta]).file, next.file);
assert.equal(restore(make, [next.file]).file, next.file);
assert.throws(() => restore(make, [explicit.file, delta]), /layer/);
assert.throws(() => restore(make, [base.file, delta, delta]), /layer/);
// #13346: a previously generated no-op could be appended repeatedly.
assert.throws(() => edit(make, next, 'A', 5), /unchanged product layer/);
const noOp = JSON.parse(delta);
noOp.header.id = 'silencer-A-5-from-5-default';
noOp.data = noOp.data.slice(0, 1);
noOp.schemas = Object.fromEntries(Object.keys(noOp.data[0].attributes).map(k => [k, noOp.schemas[k]]));
const repeated = JSON.stringify(noOp);
assert.throws(() => restore(make, [next.file, repeated, repeated]), /unchanged product layer/);
// #13346: omission cannot erase an authored value. Recreate the old
// serializer's exact reset layer, including its default body and stamp.
const omitted = JSON.parse(delta);
omitted.header.id = 'silencer-A-undefined-from-5-default';
delete omitted.data[0].attributes[key];
omitted.data[0].attributes['ifcxparam::derived'] = base.results.A.stamp;
omitted.data[0].children.Body = base.results.A.body.path;
omitted.data.length = 1;
omitted.schemas = Object.fromEntries([key, 'ifcxparam::derived'].map(k => [k, omitted.schemas[k]]));
assert.throws(() => restore(fixture(evaluate), [next.file, JSON.stringify(omitted)]), /splitter count/);

// Exercise both replay and chained edits without changing the native comparison count.
const wasmMake = fixture(evaluate);
// #13346: changing the caller's inputs cannot change the other side of a later edit.
const supplied: { A?: number } = {};
const captured = wasmMake.build(supplied);
supplied.A = 5;
const editB = edit(wasmMake, captured, 'B', 5);
assert.deepEqual(editB.next.results.A, base.results.A);
assert.equal(restore(wasmMake, [captured.file, editB.delta]).file, editB.next.file);
assert.ok(Object.isFrozen(captured.counts));

const layers = [base.file];
let cursor = base;
for (let i = 1; i < 32; i++) {
  const step = edit(wasmMake, cursor, 'A', i % 2 ? 5 : 4);
  layers.push(step.delta);
  cursor = step.next;
}
const full = restore(wasmMake, layers);
assert.equal(full.file, cursor.file);
for (const snapshot of [cursor, full])
  assert.throws(() => edit(wasmMake, snapshot, 'A', 4), /stack/);
assert.equal(edit(wasmMake, restore(wasmMake, [full.file]), 'A', 4).next.file, explicit.file);
// Storing a previously absent default still changes provenance.
assert.equal(edit(make, base, 'A', 4).next.file, explicit.file);
assert.throws(
  () => restore(make, [base.file.replace(base.results.A.stamp.inputsHash, 'sha256-' + '0'.repeat(64))]),
  /snapshot/,
);
for (const item of [base.file, next.file, delta]) {
  const { schemas, data } = JSON.parse(item);
  for (const node of data) for (const k of Object.keys(node.attributes)) assert.ok(schemas[k], k);
}

assert.throws(() => restore(make, [next.file.replace('Silencer A', 'Silencer Z')]), {
  message: 'Unrecognized product snapshot or altered bake',
});
const neg = fixture(engine, true);
// Compare both successful transports before interpreting a domain rejection.
// An exception from either engine or the parity assertion must escape the proof.
function reject(id: string, occurrence: ReturnType<typeof make.occurrence>, error: string, original = false) {
  check(id, () => {
    const type = original ? neg.type : make.type;
    const reply = engine(JSON.stringify({ original, type, occurrence }));
    assert.deepEqual(JSON.parse(reply), { error });
  });
}
const override = `not evaluable: typeOverride on ${paths.A} ${key};`;
reject('type-equal', neg.occurrence('A', 4), override, true);
reject('type-different', neg.occurrence('A', 5), override, true);
const range = `range on ${paths.A} ${key}, at #/inputs/splitters`;
reject('below-min', make.occurrence('A', 0), range);
reject('above-max', make.occurrence('A', 21), range);
reject('fractional', make.occurrence('A', 1.5), `not evaluable: valueType on ${paths.A} ${key};`);
reject('closed-gap', make.occurrence('A', 10), 'check gapOpen failed');
check('warning-two', () => {
  assert.equal(make.build({ A: 2 }).results.A.presentation.checks.gapInRange, 'fail');
});
const inherited = fixture(engine, false, { splitters: 4 });
assert.equal(inherited.build({ A: 5 }).results.A.stamp.sourceHash, next.results.A.stamp.sourceHash);
const wide = fixture(engine, false, { width: 1, length: 1.5 }).build({ A: 5 });
const outlet = wide.results.A.stamp.ports.outlet;
assert.deepEqual(outlet.frame.origin, [1.5, 0, 0]);
assert.equal(outlet.nominalSize, '1000 x 600');
reject('missing-edge', { ...make.occurrence('A'), inherits: {} }, 'Invalid type edge or pin');
const bad = make.occurrence('A');
bad.attributes['ifcxparam::ref'] = {
  definition: 'example.org/hvac/splitter-silencer@0.1.0',
  digest: 'sha256-' + 'a'.repeat(64),
};
reject('override-ref', bad, 'typeOverride on ifcxparam::ref');
assert.deepEqual(attempted, expected);
assert.deepEqual(completed, expected);
save('silencers.ifcx', base.file);
save('change-A.ifcx', delta);
save('five-four.ifcx', next.file);
save('wide.ifcx', wide.file);
save('type-scoped.ifcx', neg.build({}).file);
save(
  'illegal-override.ifcx',
  JSON.stringify({ ...JSON.parse(delta), data: [{ path: paths.A, attributes: { [key]: 5 } }] }),
);
function bytes(s: string) {
  return new TextEncoder().encode(s).buffer;
}
const diagnostic: { status: string; code?: string }[] = [];
const opts = { onParamDiagnostic: (d: { status: string; code?: string }) => diagnostic.push(d) };
const layered = await parseFederatedIfcx(
  [base.file, delta].map((s, i) => ({ buffer: bytes(s), name: i + '.ifcx' })),
  opts,
);
const standalone = await parseIfcx(bytes(next.file), opts);
for (const scene of [layered, standalone]) {
  console.log(
    scene.meshes.map((m) => [m.expressId, m.positions.length, m.indices.length]),
    scene.pathToId.get(paths.A),
    scene.pathToId.get(paths.B),
  );
  assert.equal(scene.meshes.length, 2);
  for (const side of ['A', 'B'] as const) {
    const mesh = scene.meshes.find((m) => m.expressId === scene.pathToId.get(paths[side]));
    assert.ok(mesh);
    // #13346: both readers can agree on an empty or collapsed mesh. Check each
    // against the stored triangles that section.py measures independently.
    const stored = next.results[side].body.attributes['usd::usdgeom::mesh'] as {
      points: number[][];
      faceVertexIndices: number[];
    };
    const { positions, indices } = mesh;
    assert.ok(positions.length >= 9 && indices.length >= 3, side + ' has no parsed triangles');
    assert.equal(positions.length, stored.points.length * 3);
    assert.equal(indices.length, stored.faceVertexIndices.length);
    assert.equal(indices.length % 3, 0);
    assert.ok(positions.every(Number.isFinite));
    assert.ok(indices.every(i => Number.isInteger(i) && i >= 0 && i < positions.length / 3));
    // #13346: the fixture translates B by 1.4 m along IFC Y. Compute the
    // viewer's Y-up coordinates independently of either parser's transform.
    const offset = side === 'A' ? 0 : 1.4;
    for (const [i, index] of stored.faceVertexIndices.entries()) {
      const [x, y, z] = stored.points[index];
      const start = indices[i] * 3;
      for (const [axis, expected] of [x, z, -(y + offset)].entries()) {
        // Allow float32 rounding of both the local vertex and placement.
        assert.ok(Math.abs(positions[start + axis] - expected) < 2e-7,
          side + ' misplaced parsed triangle corner ' + i + ' axis ' + axis);
      }
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const edge = (v: number) => [0, 1, 2].map(k => positions[v + k] - positions[a + k]);
      const [x, y, z] = edge(b);
      const [u, v, w] = edge(c);
      assert.ok(Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) > 0,
        side + ' has a degenerate parsed triangle at index ' + i);
    }
    const ref = standalone.meshes.find((m) => m.expressId === standalone.pathToId.get(paths[side]));
    assert.ok(ref);
    assert.deepEqual(mesh.positions, ref.positions);
    assert.deepEqual(mesh.indices, ref.indices);
  }
}
assert.deepEqual(diagnostic.filter((d) => !(d.status === 'unverified' && !d.code)), []);
save('result.json', JSON.stringify({ comparisons, attempted, completed, wasm: sha(wasm), hashes }, null, 2));
console.log('passed', comparisons);
