/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const PKG = new URL('../../packages/wasm/pkg-ifcx-param/', import.meta.url);
const WASM = new URL('ifc-lite-ifcx-param_bg.wasm', PKG);
// A prebuilt tarball older than this payload ships no `./ifcx-param`; skip rather than fail the whole suite.
const BUILT = existsSync(WASM);
const { evaluateIfcxParamSlice, IfcxParamFile, initSync } = BUILT ? await import(new URL('ifc-lite-ifcx-param.js', PKG)) : {};

export function runIfcxParamSliceContracts(test, skip) {
  if (!BUILT) {
    skip('#13035 ifcx-param slice contracts', 'run `scripts/build-wasm.sh` to build packages/wasm/pkg-ifcx-param');
    return;
  }
  initSync({ module: readFileSync(WASM) });
  const definition = readFileSync(new URL('../../rust/ifcx-kernel/tests/fixtures/lever-handle.json', import.meta.url), 'utf8');
  const values = {
    leverLength: 0.12,
    material: { ref: '0e9b6c4d-2f71-4a58-8d3e-6b1f0c7a9e25' },
    projection: 0.065,
    roseDiameter: 0.052,
  };
  const evaluate = (overrides = {}, profile = ['Body']) =>
    evaluateIfcxParamSlice(definition, JSON.stringify({ ...values, ...overrides }), profile);

  test('#13035 bakes the lever handle to the pinned child with transferable mesh buffers', () => {
    const result = evaluate();
    assert.equal(result.status, 'ok', result.message);
    assert.match(result.sourceHash, /^sha256-[a-f0-9]{64}$/);
    assert.ok(result.records.representations.Body.length > 0);
    assert.equal(result.children.length, 1);
    const [{ name, path, outputDigest, invisible, mesh: { positions, indices } }] = result.children;
    assert.equal(name, 'Body');
    assert.equal(invisible, false);
    assert.equal(path, '3f91d6d4-a366-5d11-819e-3cc3293fee87');
    assert.equal(outputDigest, 'sha256-df219a9cf01de59581e65bfe7c85fac12bac6268ccffec1cec331fbc27b25c2f');
    assert.ok(positions instanceof Float64Array && positions.length > 0 && positions.length % 3 === 0);
    assert.ok(positions.every(Number.isFinite));
    assert.ok(indices instanceof Uint32Array && indices.length > 0 && indices.length % 3 === 0);
    assert.ok(indices.every(index => index < positions.length / 3));
    const cloned = structuredClone(result, { transfer: [positions.buffer, indices.buffer] });
    assert.equal(positions.byteLength, 0);
    assert.equal(indices.byteLength, 0);
    assert.equal(cloned.children[0].outputDigest, outputDigest);
  });

  test('#13035 changed inputs change the source hash and baked geometry', () => {
    const original = evaluate();
    const changed = evaluate({ leverLength: 0.18 });
    assert.equal(changed.status, 'ok', changed.message);
    assert.notEqual(changed.sourceHash, original.sourceHash);
    assert.notEqual(changed.children[0].outputDigest, original.children[0].outputDigest);
    assert.notDeepEqual(changed.children[0].mesh.positions, original.children[0].mesh.positions);
    assert.equal(evaluate({}, []).children[0].outputDigest, original.children[0].outputDigest);
  });

  test('#13035 reports definition, input and evaluation diagnostics across WASM', () => {
    assert.equal(evaluateIfcxParamSlice('{', '{}', ['Body']).status, 'load-error');
    const unknownMember = evaluateIfcxParamSlice(
      JSON.stringify({ ...JSON.parse(definition), nope: 1 }), '{}', ['Body']);
    assert.equal(unknownMember.status, 'load-error');
    assert.match(unknownMember.path, /^#/);
    const malformed = evaluateIfcxParamSlice(definition, '{', ['Body']);
    assert.equal(malformed.status, 'evaluation-error');
    assert.equal(malformed.code, 'invalid-json');
    assert.equal(malformed.path, '#/inputs');

    const undeclared = evaluate({ 'extra/~': 1 });
    assert.equal(undeclared.status, 'evaluation-error');
    assert.equal(undeclared.code, 'undeclaredKey');
    assert.equal(undeclared.path, '#/inputs/extra~1~0');

    const outOfRange = evaluate({ projection: 0 });
    assert.equal(outOfRange.status, 'evaluation-error');
    assert.equal(outOfRange.code, 'range');
    assert.equal(outOfRange.path, '#/inputs/projection');

    // Without the input's own range the value passes the input checks and fails in the geometry.
    const unbounded = JSON.parse(definition);
    delete unbounded.inputs.projection.range;
    const invalidInterval = evaluateIfcxParamSlice(
      JSON.stringify(unbounded), JSON.stringify({ ...values, projection: 0 }), ['Body']);
    assert.equal(invalidInterval.status, 'evaluation-error');
    assert.equal(invalidInterval.code, 'interval');
    assert.equal(invalidInterval.path, '#/representations/0/ops/1/z');
  });

  test('#13035 the profile selects which representations are baked', () => {
    const basin = readFileSync(new URL('../../rust/ifcx-kernel/tests/fixtures/wall-basin.json', import.meta.url), 'utf8');
    const basinValues = JSON.stringify({
      depth: 0.45,
      material: { ref: 'a243b7a1-718b-572d-82be-88907b548174' },
      tapHoleOffset: 0.09,
      width: 0.6,
    });
    const clearance = evaluateIfcxParamSlice(basin, basinValues, ['Clearance']);
    assert.equal(clearance.status, 'ok', clearance.message);
    const functional = clearance.children.find(child => child.name === 'Clearance.functional');
    assert.equal(functional?.outputDigest, 'sha256-f2d982aa8e20e4637e32777ed2960fec9df11e92f0d98549537c1de123894859');
    assert.equal(functional?.invisible, true);
    const plain = evaluateIfcxParamSlice(basin, basinValues, []);
    assert.equal(plain.status, 'ok', plain.message);
    assert.deepEqual(plain.children.map(child => child.name), ['Body']);
    // ifcx-param#95: the handle declares no envelopes, so requesting Clearance
    // leaves it with the same effective profile as a Body-only basin.
    assert.match(plain.bakeProfileDigest, /^sha256-[a-f0-9]{64}$/);
    assert.equal(evaluate({}, ['Clearance']).bakeProfileDigest, plain.bakeProfileDigest);
    assert.notEqual(clearance.bakeProfileDigest, plain.bakeProfileDigest);
  });

  test('#13035 a difference is baked by the ifc-lite kernel to the native pin', () => {
    const plate = readFileSync(new URL('../../rust/ifcx-kernel/tests/fixtures/drilled-plate.json', import.meta.url), 'utf8');
    const result = evaluateIfcxParamSlice(plate, '{}', ['Body']);
    assert.equal(result.status, 'ok', result.message);
    assert.equal(result.children[0].outputDigest, 'sha256-6a1297d2f5017040e204d22bfba2e4b000c588602faa1d9e633c01fb24a750ca');
  });

  test('ifcx-param#34 the occurrences of a file evaluate from their nodes and the documents it embeds', () => {
    const { data } = JSON.parse(readFileSync(new URL('../../tests/vectors/ifcx-param/catalog-products.ifcx', import.meta.url), 'utf8'));
    const documents = data.flatMap(({ attributes }) => attributes['ifcxparam::definition'] ?? []);
    const nodeOf = new Map(data.map(node => [node.path, node]));
    const own = ({ attributes, inherits = {} }) => ({ inherits, attributes: Object.fromEntries(
      Object.entries(attributes).filter(([key]) => !key.startsWith('usd::') && key !== 'ifcxparam::derived')) });
    const evaluate = (file, occurrence, change = {}) => {
      const type = nodeOf.get(Object.values(occurrence.inherits)[0]);
      const changed = own(type);
      Object.assign(changed.attributes, change);
      return file.evaluate(type.attributes['ifcxparam::ref'].digest, occurrence.path,
        JSON.stringify({ [occurrence.path]: own(occurrence), [type.path]: changed }), ['Body', 'Clearance']);
    };
    const occurrences = data.filter(node => node.attributes['ifcxparam::derived']).sort((a, b) => a.path < b.path ? -1 : 1);
    assert.equal(occurrences.length, 4);
    const file = new IfcxParamFile(documents, []);
    for (const occurrence of occurrences) {
      const result = evaluate(file, occurrence);
      assert.equal(result.status, 'ok', result.message);
      const stamp = occurrence.attributes['ifcxparam::derived'];
      assert.equal(result.sourceHash, stamp.sourceHash);
      assert.equal(result.bakeProfileDigest, stamp.bakeProfileDigest);
      assert.deepEqual(result.children.map(child => child.name).sort(), Object.keys(stamp.outputDigest).sort());
    }
    const basin = occurrences.find(node => nodeOf.get(Object.values(node.inherits)[0]).attributes['ifcxparam::row'] === 'B600');
    const width = 'ifcxparam::value::org.example::sanitary.wall-basin::width';
    const other = evaluate(file, basin, { [width]: 0.61 });
    assert.equal(other.status, 'evaluation-error');
    assert.match(other.code, /^row(Mismatch|NoMatch)$/);
    assert.equal(evaluate(file, basin, { [width]: '0.6' }).code, 'valueType');
    file.free();

    // Without the documents the pins of the nodes lead nowhere.
    const digest = `sha256-${createHash('sha256').update(documents[0]).digest('hex')}`;
    const empty = new IfcxParamFile([], []);
    const missing = empty.evaluate(digest, basin.path, '{}', []);
    assert.deepEqual([missing.status, missing.code], ['load-error', 'unresolved']);
    empty.free();
  });
}
