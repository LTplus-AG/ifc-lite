/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { IfcxFile, IfcxNode } from './types.js';
import { IFCLITE_ATTR, PROVENANCE_KEY } from './types.js';
import { composeFederated } from './federated-composition.js';
import { createLayerStack } from './layer-stack.js';
import { createProvenanceManifest, setProvenance } from './provenance.js';
import { findDivergentAttributes, type AttributeOpinions } from './opinions.js';
import { addIfcxOverlay, parseFederatedIfcx } from './index.js';

const FIRE = 'bsi::ifc::prop::FireRating';
const CLASS = { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' } };

function makeFile(data: IfcxNode[], principal?: string): IfcxFile {
  const file: IfcxFile = {
    header: { id: 'test', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 'test', timestamp: '2026-10-28T00:00:00Z' },
    imports: [],
    schemas: {},
    data,
  };
  if (!principal) return file;
  return setProvenance(file, createProvenanceManifest({
    author: { kind: 'human', principal },
    intent: 'test layer',
    base: null,
    created: '2026-10-28T00:00:00Z',
  }));
}

/** Later files are stronger (parseFederatedIfcx order). */
function stackOf(files: IfcxFile[]) {
  const stack = createLayerStack();
  files.forEach((file, i) => {
    stack.addLayerAt(file, new ArrayBuffer(0), `layer-${i}`, 0, { type: 'buffer', name: `layer-${i}` });
  });
  return stack;
}

function opinionsByPath(composed: ReturnType<typeof composeFederated>['composed']) {
  const out = new Map<string, AttributeOpinions>();
  for (const [path, node] of composed) if (node.opinions) out.set(path, node.opinions);
  return out;
}

const architect = makeFile([{ path: 'wall-1', attributes: { ...CLASS, [FIRE]: 'EI 60' } }], 'arch@studio.example');
const consultant = makeFile([{ path: 'wall-1', attributes: { [FIRE]: 'EI 90' } }], 'fire@consult.example');

describe('opinion retention (federated composition)', () => {
  it('is off by default: composition keeps no opinions', () => {
    const { composed } = composeFederated(stackOf([architect, consultant]));
    assert.equal(composed.get('wall-1')?.opinions, undefined);
  });

  it('keeps every layer value, weakest first, strongest last = composed value', () => {
    const { composed } = composeFederated(stackOf([architect, consultant]), { retainOpinions: true });
    const wall = composed.get('wall-1');
    assert.ok(wall?.opinions);
    const fire = wall.opinions.get(FIRE);
    assert.deepEqual(fire?.map((o) => [o.layerName, o.principal, o.value]), [
      ['layer-0', 'arch@studio.example', 'EI 60'],
      ['layer-1', 'fire@consult.example', 'EI 90'],
    ]);
    assert.equal(wall.attributes.get(FIRE), fire?.at(-1)?.value, 'last opinion must be the composed value');
  });

  it('keeps a stated principal as written, even empty; drops a non-string one', () => {
    const withPrincipal = (principal: unknown): IfcxFile => {
      const file = makeFile([{ path: 'wall-1', attributes: { [FIRE]: 'EI 30' } }]);
      const author = { kind: 'human', principal };
      return { ...file, header: { ...file.header, [PROVENANCE_KEY]: { author } } as IfcxFile['header'] };
    };
    const { composed } = composeFederated(stackOf([withPrincipal(''), withPrincipal(42), makeFile([{ path: 'wall-1', attributes: { [FIRE]: 'EI 60' } }])]), { retainOpinions: true });
    const fire = composed.get('wall-1')?.opinions?.get(FIRE) ?? [];
    assert.deepEqual(fire.map((o) => ['principal' in o, o.principal]), [[true, ''], [false, undefined], [false, undefined]]);
  });

  it('reads a layer again after its manifest is replaced or edited in place (#12390)', () => {
    const data = [{ path: 'wall-1', attributes: { [FIRE]: 'EI 30' } }];
    const file = makeFile(data, 'alice');
    const principalOf = () =>
      composeFederated(stackOf([file]), { retainOpinions: true }).composed.get('wall-1')?.opinions?.get(FIRE)?.[0]?.principal;
    assert.equal(principalOf(), 'alice');
    file.header = makeFile(data, 'bob').header;
    assert.equal(principalOf(), 'bob');
    // Edited in place: the same manifest object, a new principal.
    const manifest = (file.header as unknown as Record<string, { author: { principal: string } }>)[PROVENANCE_KEY];
    manifest.author.principal = 'carol';
    assert.equal(principalOf(), 'carol');
  });

  it('lists disagreements, and not agreements', () => {
    const agrees = makeFile([{ path: 'wall-1', attributes: { [FIRE]: 'EI 60' } }]);
    const { composed } = composeFederated(stackOf([architect, agrees, consultant]), { retainOpinions: true });
    const divergent = findDivergentAttributes(opinionsByPath(composed));
    assert.deepEqual(divergent.map((d) => [d.path, d.attribute, d.opinions.length]), [['wall-1', FIRE, 3]]);

    const { composed: agreed } = composeFederated(stackOf([architect, agrees]), { retainOpinions: true });
    assert.deepEqual(findDivergentAttributes(opinionsByPath(agreed)), []);
  });

  it('compares values canonically, not by key order', () => {
    const a = makeFile([{ path: 'wall-1', attributes: { x: { a: 1, b: 2 } } }]);
    const b = makeFile([{ path: 'wall-1', attributes: { x: { b: 2, a: 1 } } }]);
    const { composed } = composeFederated(stackOf([a, b]), { retainOpinions: true });
    assert.equal(composed.get('wall-1')?.opinions?.get('x')?.length, 2);
    assert.deepEqual(findDivergentAttributes(opinionsByPath(composed)), []);
  });

  it('records one opinion per layer: the last node for the path wins within it', () => {
    const twice = makeFile([
      { path: 'wall-1', attributes: { [FIRE]: 'EI 30' } },
      { path: 'wall-1', attributes: { [FIRE]: 'EI 60' } },
    ]);
    const { composed } = composeFederated(stackOf([twice]), { retainOpinions: true });
    assert.deepEqual(composed.get('wall-1')?.opinions?.get(FIRE)?.map((o) => o.value), ['EI 60']);
  });

  it('retains a null removal as an opinion that diverges from a value', () => {
    const removes = makeFile([{ path: 'wall-1', attributes: { [FIRE]: null } }]);
    const { composed } = composeFederated(stackOf([architect, removes]), { retainOpinions: true });
    const wall = composed.get('wall-1');
    assert.equal(wall?.attributes.has(FIRE), false, 'removal still removes the composed value');
    assert.deepEqual(wall?.opinions?.get(FIRE)?.map((o) => o.value), ['EI 60', null]);
    assert.equal(findDivergentAttributes(opinionsByPath(composed)).length, 1);
  });

  it('keeps only own opinions; inherited values stay on the inherited node', () => {
    const typed = makeFile([
      { path: 'wall-type', attributes: { [FIRE]: 'EI 60' } },
      { path: 'wall-1', inherits: { type: 'wall-type' }, attributes: CLASS },
    ]);
    const { composed } = composeFederated(stackOf([typed]), { retainOpinions: true });
    assert.equal(composed.get('wall-1')?.attributes.get(FIRE), 'EI 60', 'inheritance still applies');
    assert.equal(composed.get('wall-1')?.opinions?.has(FIRE), false);
    assert.deepEqual(composed.get('wall-type')?.opinions?.get(FIRE)?.map((o) => o.value), ['EI 60']);
  });

  it('drops opinions of tombstoned nodes with the node', () => {
    const deletes = makeFile([{ path: 'wall-1', attributes: { [IFCLITE_ATTR.DELETED]: true } }]);
    const { composed } = composeFederated(stackOf([architect, consultant, deletes]), { retainOpinions: true });
    assert.equal(composed.has('wall-1'), false);
    assert.deepEqual(findDivergentAttributes(opinionsByPath(composed)), []);
  });

  it('does not retain the tombstone marker on a resurrected node', () => {
    const deletes = makeFile([{ path: 'wall-1', attributes: { [IFCLITE_ATTR.DELETED]: true } }]);
    const restores = makeFile([{ path: 'wall-1', attributes: { [IFCLITE_ATTR.DELETED]: false } }]);
    const { composed } = composeFederated(stackOf([architect, deletes, restores]), { retainOpinions: true });
    const wall = composed.get('wall-1');
    assert.equal(wall?.attributes.has(IFCLITE_ATTR.DELETED), false);
    assert.equal(wall?.opinions?.has(IFCLITE_ATTR.DELETED), false);
    assert.deepEqual(findDivergentAttributes(opinionsByPath(composed)), []);
  });

  it('compares values canonicalStringify rejects by value, without throwing', () => {
    const op = (value: unknown) => ({ layerId: 'l', layerName: 'l', value });
    const divergent = (...values: unknown[]) =>
      findDivergentAttributes(new Map([['wall-1', new Map([[FIRE, values.map(op)]])]])).length === 1;
    assert.equal(divergent(Number.NaN, Number.NaN), false);
    // Two layers each parsing {"n":1e400} hold equal values.
    assert.equal(divergent(JSON.parse('{"n":1e400}'), JSON.parse('{"n":1e400}')), false);
    assert.equal(divergent(JSON.parse('{"n":1e400}'), { n: null }), true);
    assert.equal(divergent(Infinity, 'EI 90'), true);
    assert.equal(divergent(Number.NaN, null), true);
    assert.equal(divergent(1n, 1), true);
    // An in-memory undefined keeps the attribute; null removes it.
    assert.equal(divergent(undefined, null), true);
    assert.equal(divergent({ a: 1, b: undefined }, { a: 1 }), false);
    // Keys sort by their NFC form: decomposed 'e\u0301' sorts before 'f' raw, after it normalized.
    assert.equal(divergent({ 'e\u0301': 1, f: 2 }, { '\u00e9': 1, f: 2 }), false);
    // Both spellings in one object: order no longer depends on insertion order.
    assert.equal(divergent({ '\u00e9': 1, 'e\u0301': 2 }, { 'e\u0301': 2, '\u00e9': 1 }), false);
    // Past the 512-level cap (or cyclic): identity, never a stack overflow.
    const deep = (n: number) => { let v: unknown = 1; for (let i = 0; i < n; i++) v = [v]; return v; };
    const deepValue = deep(20000);
    assert.equal(divergent(deepValue, deepValue), false);
    assert.equal(divergent(deep(20000), deep(20000)), true);
    assert.equal(divergent(deep(100), deep(100)), false, 'below the cap: structural');
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    assert.equal(divergent(cyclic, cyclic), false);
    assert.equal(divergent(cyclic, { a: 1 }), true);
    // Non-plain objects: Date by time, Map/Set by identity, never equal to {}.
    assert.equal(divergent(new Date(0), new Date(1)), true);
    assert.equal(divergent(new Date(5), new Date(5)), false);
    assert.equal(divergent(new Map([['a', 1]]), new Map([['a', 2]])), true);
    assert.equal(divergent(new Set(), {}), true);
    assert.equal(divergent(Object.create(null) as object, {}), false, 'a null-prototype record is a plain record');
  });
});

describe('opinion retention (parse API)', () => {
  const buf = (file: IfcxFile) => new TextEncoder().encode(JSON.stringify(file)).buffer;

  it('returns attributeOpinions only when asked', async () => {
    const files = [{ buffer: buf(architect), name: 'arch.ifcx' }, { buffer: buf(consultant), name: 'fire.ifcx' }];
    const plain = await parseFederatedIfcx(files);
    assert.equal(plain.attributeOpinions, undefined);

    const retained = await parseFederatedIfcx(files, { retainOpinions: true });
    assert.ok(retained.attributeOpinions);
    const divergent = findDivergentAttributes(retained.attributeOpinions);
    assert.deepEqual(divergent.map((d) => [d.path, d.attribute, d.opinions.map((o) => o.layerName)]), [
      ['wall-1', FIRE, ['arch.ifcx', 'fire.ifcx']],
    ]);
  });

  it('keeps retaining across an overlay add', async () => {
    const base = await parseFederatedIfcx([{ buffer: buf(architect), name: 'arch.ifcx' }], { retainOpinions: true });
    assert.deepEqual(findDivergentAttributes(base.attributeOpinions ?? new Map()), []);
    const updated = await addIfcxOverlay(base, buf(consultant), 'fire.ifcx', { retainOpinions: true });
    assert.equal(findDivergentAttributes(updated.attributeOpinions ?? new Map()).length, 1);
  });
});
