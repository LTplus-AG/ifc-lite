/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseIfcx } from './index.js';
import { buildHierarchy } from './hierarchy-builder.js';
import { snapshotAttribute } from './imported-snapshot.js';
import { bakeLayers } from './bake.js';
import { canonicalizeLayer, computeLayerId } from './canonical.js';
import { mergeChildren, mergeInherits, noLostEdges } from './removed-children.js';
import { combine, quantityLiteral, sameDimension } from './param/value-types.js';
import { buildReachableAttributeIndex, walkComposedFrames } from './traversal.js';
import { kindOfExpression, type TypeNames } from './param/expression-type.js';
import { readExportScene } from './param/export-scene.js';
import { ATTR, IFCLITE_ATTR, PROVENANCE_KEY, type ComposedNode, type IfcxFile } from './types.js';

const HEADER = {
  id: 'resilience-test',
  ifcxVersion: 'ifcx_alpha',
  dataVersion: '1.0.0',
  author: 'test',
  timestamp: '2026-12-29T00:00:00Z',
};

const VALID_TRIANGLE = {
  points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  faceVertexIndices: [0, 1, 2],
};

function toBuffer(file: IfcxFile): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(file));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function makeComposedNode(path: string, classCode?: string, attrs?: Record<string, unknown>): ComposedNode {
  const attributes = new Map<string, unknown>();
  if (classCode) attributes.set(ATTR.CLASS, { code: classCode, uri: `urn:${classCode}` });
  for (const [k, v] of Object.entries(attrs ?? {})) attributes.set(k, v);
  return { path, attributes, children: new Map() };
}

describe('IFCX resilience hardening', () => {
  it('1. skips malformed usd::usdgeom::mesh, drops invalid normals so finite normals are recomputed, and guards diffuseColor/opacity', async () => {
    const file: IfcxFile = {
      header: HEADER,
      imports: [],
      schemas: {},
      data: [
        {
          path: 'proj',
          attributes: { [ATTR.CLASS]: { code: 'IfcProject', uri: '' } },
          children: { a: 'empty', b: 'flat', c: 'badIdx', d: 'negIdx', e: 'badPt', e2: 'hugePt', f: 'badNormal2', g: 'badNormalNaN', g2: 'hugeNormal', h: 'badColor', i: 'good' },
        },
        { path: 'empty', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: {} } },
        { path: 'flat', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { points: [1, 2, 3], faceVertexIndices: [0, 1, 2] } } },
        { path: 'badIdx', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { points: VALID_TRIANGLE.points, faceVertexIndices: 'nope' } } },
        { path: 'negIdx', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { points: VALID_TRIANGLE.points, faceVertexIndices: [0, -1, 2] } } },
        { path: 'badPt', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { points: [[0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
        { path: 'hugePt', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { points: [[1e39, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
        { path: 'badNormal2', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { ...VALID_TRIANGLE, normals: [[0, 1], [0, 1], [0, 1]] } } },
        { path: 'badNormalNaN', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { ...VALID_TRIANGLE, normals: [[Number.NaN, 0, 1], [0, 1, 0], [0, 0, 1]] } } },
        { path: 'hugeNormal', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: { ...VALID_TRIANGLE, normals: [[1e39, 0, 0], [0, 1, 0], [0, 0, 1]] } } },
        {
          path: 'badColor',
          attributes: {
            [ATTR.CLASS]: { code: 'IfcWall', uri: '' },
            [ATTR.DIFFUSE_COLOR]: { r: 1, g: 0, b: 0 },
            [ATTR.OPACITY]: 'opaque',
            [ATTR.MESH]: VALID_TRIANGLE,
          },
        },
        {
          path: 'good',
          attributes: {
            [ATTR.CLASS]: { code: 'IfcWall', uri: '' },
            [ATTR.DIFFUSE_COLOR]: [0.2, 0.4, 0.6],
            [ATTR.OPACITY]: 0.5,
            [ATTR.MESH]: VALID_TRIANGLE,
          },
        },
      ],
    };

    const result = await parseIfcx(toBuffer(file));
    assert.equal(result.meshes.length, 5);
    const byPath = new Map(result.meshes.map((m) => [result.idToPath.get(m.expressId), m]));
    assert.equal(byPath.has('hugePt'), false);
    assert.deepEqual(byPath.get('badColor')?.color, [0.8, 0.8, 0.8, 1]);
    assert.deepEqual(byPath.get('good')?.color, [0.2, 0.4, 0.6, 0.5]);
    for (const key of ['badNormal2', 'badNormalNaN', 'hugeNormal']) {
      const m = byPath.get(key);
      assert.ok(m, `expected mesh for ${key}`);
      assert.equal(m.normals.length, 9);
      assert.ok([...m.normals].every(Number.isFinite), `${key} normals must be finite`);
    }
  });

  it('2. bounds spatial DAGs, breaks spatial cycles, handles deep chains, and ignores non-finite elevations', () => {
    // 2a: cycle
    const projC = makeComposedNode('proj', 'IfcProject');
    const bldgC = makeComposedNode('bldg', 'IfcBuilding');
    projC.children.set('b', bldgC);
    bldgC.children.set('self', bldgC);
    const cycleH = buildHierarchy(new Map([['proj', projC], ['bldg', bldgC]]), new Map([['proj', 1], ['bldg', 2]]));
    assert.equal(cycleH.project.children.length, 1);
    assert.equal(cycleH.project.children[0].children.length, 0);

    // 2b: diamond DAG (depth 18 would allocate 524,288 nodes without visited guard)
    const composed = new Map<string, ComposedNode>();
    const pathToId = new Map<string, number>();
    const projD = makeComposedNode('proj', 'IfcProject');
    composed.set('proj', projD);
    pathToId.set('proj', 1);
    const levels: ComposedNode[] = [];
    for (let i = 0; i <= 18; i++) {
      const s = makeComposedNode(`s${i}`, 'IfcSpace');
      levels.push(s);
      composed.set(s.path, s);
      pathToId.set(s.path, i + 2);
    }
    projD.children.set('s0', levels[0]);
    for (let i = 0; i < 18; i++) {
      levels[i].children.set('a', levels[i + 1]);
      levels[i].children.set('b', levels[i + 1]);
    }
    const diamondH = buildHierarchy(composed, pathToId);
    let spatialCount = 0;
    const countStack = [diamondH.project];
    while (countStack.length > 0) {
      const cur = countStack.pop()!;
      spatialCount++;
      for (const c of cur.children) countStack.push(c);
    }
    assert.equal(spatialCount, 20);

    // 2c: shared room under storeyA->zone->room and directly under storeyB->room assigns room & wall to storeyB in BOTH orders
    for (const reverseOrder of [false, true]) {
      const projS = makeComposedNode('proj', 'IfcProject');
      const storeyA = makeComposedNode('storeyA', 'IfcBuildingStorey');
      const storeyB = makeComposedNode('storeyB', 'IfcBuildingStorey');
      const zone = makeComposedNode('zone', 'IfcSpatialZone');
      const room = makeComposedNode('room', 'IfcSpace');
      const wall = makeComposedNode('wall', 'IfcWall');
      if (reverseOrder) {
        projS.children.set('b', storeyB);
        projS.children.set('a', storeyA);
      } else {
        projS.children.set('a', storeyA);
        projS.children.set('b', storeyB);
      }
      storeyA.children.set('z', zone);
      zone.children.set('r', room);
      storeyB.children.set('r', room);
      room.children.set('w', wall);
      const sharedH = buildHierarchy(
        new Map([['proj', projS], ['storeyA', storeyA], ['storeyB', storeyB], ['zone', zone], ['room', room], ['wall', wall]]),
        new Map([['proj', 1], ['storeyA', 2], ['storeyB', 3], ['zone', 4], ['room', 5], ['wall', 6]]),
      );
      assert.equal(sharedH.elementToStorey.get(5), 3);
      assert.equal(sharedH.elementToStorey.get(6), 3);
      assert.deepEqual(sharedH.byStorey.get(3), [6]);
      assert.deepEqual(sharedH.byStorey.get(2), []);
    }

    // 2d: deep chain + non-finite elevation
    const deepComposed = new Map<string, ComposedNode>();
    const deepIds = new Map<string, number>();
    const deepProj = makeComposedNode('proj', 'IfcProject');
    const badStorey = makeComposedNode('storey', 'IfcBuildingStorey', { 'bsi::ifc::prop::Elevation': Number.POSITIVE_INFINITY });
    deepProj.children.set('st', badStorey);
    deepComposed.set('proj', deepProj).set('storey', badStorey);
    deepIds.set('proj', 1).set('storey', 2);
    let prev = badStorey;
    for (let i = 0; i < 4_500; i++) {
      const sp = makeComposedNode(`sp-${i}`, 'IfcSpace');
      prev.children.set('next', sp);
      deepComposed.set(sp.path, sp);
      deepIds.set(sp.path, i + 3);
      prev = sp;
    }
    const leafWall = makeComposedNode('wall', 'IfcWall');
    prev.children.set('w', leafWall);
    deepComposed.set('wall', leafWall);
    deepIds.set('wall', 99999);
    const deepH = buildHierarchy(deepComposed, deepIds);
    assert.equal(deepH.storeyElevations.get(2), 0);
    assert.equal(deepH.getPath(99999).length, 4_502);
  });

  it('3. fails fast with RangeError on exponential imported-graph diamond DAGs while permitting valid shared assemblies', async () => {
    // Ordinary, invisible, type-node, and cyclic depth-18 diamonds (524,287 visits > 500,000) all fail fast in preflight.
    const makeDiamond = (variant: 'plain' | 'invisible' | 'type' | 'cyclic'): IfcxFile['data'] => {
      const depth = 18;
      const d: IfcxFile['data'] = [
        { path: 'proj', attributes: { [ATTR.CLASS]: { code: 'IfcProject', uri: '' } }, children: { d0: 'd0' } },
      ];
      for (let i = 0; i < depth; i++) {
        const attrs = i === 0 && variant === 'invisible'
          ? { [ATTR.VISIBILITY]: { visibility: 'invisible' } }
          : i === 0 && variant === 'type'
            ? { [ATTR.CLASS]: { code: 'IfcWallType', uri: '' } }
            : undefined;
        d.push({ path: `d${i}`, ...(attrs ? { attributes: attrs } : {}), children: { a: `d${i + 1}`, b: `d${i + 1}` } });
      }
      d.push({
        path: `d${depth}`,
        attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' }, [ATTR.MESH]: VALID_TRIANGLE },
        ...(variant === 'cyclic' ? { children: { back: 'd0' } } : {}),
      });
      return d;
    };

    for (const variant of ['plain', 'invisible', 'type', 'cyclic'] as const) {
      await assert.rejects(
        () => parseIfcx(toBuffer({ header: HEADER, imports: [], schemas: {}, data: makeDiamond(variant) })),
        (err: unknown) => err instanceof RangeError && /event budget/.test(err.message),
      );
    }

    // Valid shared assembly: 150 walls each placing a 150-part assembly (22,500 distinct meshes) must succeed.
    const parts = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`p${i}`, `part-${i}`]));
    const walls = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`w${i}`, `wall-${i}`]));
    const sharedData: IfcxFile['data'] = [
      { path: 'proj', attributes: { [ATTR.CLASS]: { code: 'IfcProject', uri: '' } }, children: walls },
      ...Array.from({ length: 150 }, (_, i) => ({
        path: `wall-${i}`,
        attributes: {
          [ATTR.CLASS]: { code: 'IfcWall', uri: '' },
          [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [i, 0, 0, 1]] },
        },
        children: { asm: 'assembly' },
      })),
      { path: 'assembly', children: parts },
      ...Array.from({ length: 150 }, (_, i) => ({ path: `part-${i}`, attributes: { [ATTR.MESH]: VALID_TRIANGLE } })),
    ];
    const shared = await parseIfcx(toBuffer({ header: HEADER, imports: [], schemas: {}, data: sharedData }));
    assert.equal(shared.meshes.length, 22_500);
  });

  it('4. snapshotAttribute clones deeply nested structures and cycles iteratively without stack overflow', () => {
    let deep: unknown = { leaf: 42 };
    for (let i = 0; i < 5_000; i++) deep = [deep];
    const cloned = snapshotAttribute(deep);
    assert.notEqual(cloned, deep);
    let cur = cloned;
    for (let i = 0; i < 5_000; i++) {
      assert.ok(Array.isArray(cur));
      cur = cur[0];
    }
    assert.deepEqual(cur, { leaf: 42 });

    const cyclic: Record<string, unknown> = { map: new Map<unknown, unknown>(), set: new Set<unknown>() };
    cyclic.self = cyclic;
    (cyclic.map as Map<unknown, unknown>).set(cyclic, 'ok');
    (cyclic.set as Set<unknown>).add(cyclic);
    const cyclicClone = snapshotAttribute(cyclic) as Record<string, unknown>;
    assert.notEqual(cyclicClone, cyclic);
    assert.equal(cyclicClone.self, cyclicClone);
    assert.equal((cyclicClone.map as Map<unknown, unknown>).get(cyclicClone), 'ok');
    assert.ok((cyclicClone.set as Set<unknown>).has(cyclicClone));
  });

  it('5. bakeLayers preserves own __proto__ keys without mutating prototypes', () => {
    const rawJson = JSON.stringify({
      header: HEADER,
      imports: [],
      schemas: {},
      data: [
        { path: 'root', children: {} },
        { path: 'child', attributes: { ok: 1 } },
      ],
    }).replace('"schemas":{}', '"schemas":{"__proto__":{"polluted":true}}')
      .replace('"children":{}', '"children":{"__proto__":"child"}');

    const layer = JSON.parse(rawJson) as IfcxFile;
    const baked = bakeLayers([layer]);

    assert.equal(Object.getPrototypeOf(baked.schemas), Object.prototype);
    assert.equal(Object.hasOwn(baked.schemas, '__proto__'), true);
    assert.equal((baked.schemas as Record<string, unknown>).polluted, undefined);

    const root = baked.data.find((n) => n.path === 'root');
    assert.ok(root?.children);
    assert.equal(Object.getPrototypeOf(root.children), Object.prototype);
    assert.equal(Object.hasOwn(root.children, '__proto__'), true);
    assert.equal(root.children['__proto__'], 'child');
  });

  it('6. canonicalizeLayer and computeLayerId preserve __proto__ keys across derived stripping and keep array manifests', () => {
    const baseJson = JSON.stringify({
      header: HEADER,
      imports: [],
      schemas: {},
      data: [{ path: 'n', attributes: {} }],
    });
    const withoutDerived = JSON.parse(
      baseJson.replace('"attributes":{}', '"attributes":{"__proto__":{"x":1},"name":"a"}'),
    ) as IfcxFile;
    const withDerived = JSON.parse(
      baseJson.replace('"attributes":{}', `"attributes":{"__proto__":{"x":1},"name":"a","${IFCLITE_ATTR.DERIVED}::cache":123}`),
    ) as IfcxFile;

    for (const layer of [withoutDerived, withDerived]) {
      const parsed = JSON.parse(new TextDecoder().decode(canonicalizeLayer(layer))) as {
        data: Array<{ attributes: Record<string, unknown> }>;
      };
      const attrs = parsed.data[0].attributes;
      assert.equal(Object.hasOwn(attrs, '__proto__'), true);
      assert.deepEqual(attrs['__proto__'], { x: 1 });
    }
    assert.equal(computeLayerId(withoutDerived), computeLayerId(withDerived));

    const arrayManifestFile = JSON.parse(JSON.stringify({
      header: { ...HEADER, [PROVENANCE_KEY]: [1, 2, 3] },
      imports: [],
      schemas: {},
      data: [],
    })) as IfcxFile;
    const canonicalText = new TextDecoder().decode(canonicalizeLayer(arrayManifestFile));
    assert.ok(canonicalText.includes(`"${PROVENANCE_KEY}":[1,2,3]`), canonicalText);
  });

  it('7. mergeChildren and mergeInherits preserve __proto__ string edges and ignore non-string/non-null targets', () => {
    const node = { path: 'p', children: {} as Record<string, string | null>, inherits: {} as Record<string, string | null> };
    const lost = noLostEdges();
    const validProto = JSON.parse('{"__proto__":"targetA"}') as Record<string, string | null>;
    const badProto = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, string | null>;

    mergeChildren(node, validProto, lost);
    mergeInherits(node, validProto, lost);
    assert.equal(Object.hasOwn(node.children, '__proto__'), true);
    assert.equal(node.children['__proto__'], 'targetA');
    assert.equal(Object.hasOwn(node.inherits, '__proto__'), true);
    assert.equal(node.inherits['__proto__'], 'targetA');

    mergeChildren(node, badProto, lost);
    mergeInherits(node, badProto, lost);
    assert.equal(Object.getPrototypeOf(node.children), Object.prototype);
    assert.equal(Object.getPrototypeOf(node.inherits), Object.prototype);
    assert.equal((node.children as Record<string, unknown>).polluted, undefined);
    assert.equal((node.inherits as Record<string, unknown>).polluted, undefined);
    assert.equal(node.children['__proto__'], 'targetA');
  });

  it('8. quantityLiteral caps long unit strings and combine/sameDimension ignore prototype properties', () => {
    const longUnit = `${'mm3.'.repeat(50_000)}mm3`;
    assert.equal(quantityLiteral({ q: '1', u: longUnit }), undefined);
    assert.equal(quantityLiteral({ q: '1', u: `${'m.'.repeat(16)}m` }), undefined);
    assert.equal(quantityLiteral({ q: '250', u: 'mm' }, 'length'), 0.25);

    assert.deepEqual(combine({ m: 1 }, { constructor: 1 }, 1), { m: 1, constructor: 1 });
    const protoMatch: Record<string, number> = {};
    Object.defineProperty(protoMatch, 'toString', { value: Object.prototype.toString, enumerable: true });
    assert.equal(sameDimension(protoMatch, { m: 1 }), false);
  });

  it('9. buildReachableAttributeIndex and walkComposedFrames handle deep chains and cycle memoization accurately', () => {
    // 9a: 15,000-node chain
    const chain = new Map<string, ComposedNode>();
    let prev: ComposedNode | null = null;
    for (let i = 0; i < 15_000; i++) {
      const n = makeComposedNode(`n${i}`);
      chain.set(n.path, n);
      if (prev) prev.children.set('next', n);
      prev = n;
    }
    prev!.attributes.set(ATTR.MESH, VALID_TRIANGLE);
    const index = buildReachableAttributeIndex(chain, ATTR.MESH);
    assert.equal(index.get('n0'), true);
    assert.equal(index.get('n14999'), true);

    let walked = 0;
    walkComposedFrames(chain, () => { walked++; });
    assert.equal(walked, 15_000);

    // 9b: cycle A -> B -> A where A also has M after B
    const a = makeComposedNode('A');
    const b = makeComposedNode('B');
    const m = makeComposedNode('M', undefined, { [ATTR.MESH]: VALID_TRIANGLE });
    a.children.set('toB', b);
    a.children.set('toM', m);
    b.children.set('toA', a);
    const cycleIndex = buildReachableAttributeIndex(new Map([['A', a], ['B', b], ['M', m]]), ATTR.MESH);
    assert.equal(cycleIndex.get('A'), true);
    assert.equal(cycleIndex.get('B'), true);
    assert.equal(cycleIndex.get('M'), true);
  });

  it('10. kindOfExpression bounds recursion depth and readExportScene rejects non-finite transform overflows', () => {
    const names: TypeNames = { declared: () => undefined, column: () => undefined };
    let expr: Record<string, unknown> = { op: 'lit', args: [1] };
    for (let i = 0; i < 6_000; i++) expr = { op: 'neg', args: [expr] };
    assert.equal(kindOfExpression(expr, names), undefined);

    const scale = (s: number) => ({
      transform: [
        [s, 0, 0, 0],
        [0, s, 0, 0],
        [0, 0, s, 0],
        [0, 0, s, 1],
      ],
    });
    const scene = readExportScene([{
      header: HEADER,
      imports: [],
      schemas: {},
      data: [
        { path: 'proj', attributes: { [ATTR.CLASS]: { code: 'IfcProject', uri: '' } }, children: { grp: 'grp' } },
        { path: 'grp', attributes: { [ATTR.TRANSFORM]: scale(1e200) }, children: { storey: 'storey' } },
        { path: 'storey', attributes: { [ATTR.CLASS]: { code: 'IfcBuildingStorey', uri: '' }, [ATTR.TRANSFORM]: scale(1e200) }, children: { wall: 'wall' } },
        { path: 'wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: '' } }, children: { body: 'body', far: 'far' } },
        { path: 'body', attributes: { [ATTR.TRANSFORM]: scale(1e200), [ATTR.MESH]: VALID_TRIANGLE } },
        {
          path: 'far',
          attributes: {
            [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [1e308, 0, 0, 1]] },
            [ATTR.MESH]: { points: [[1e308, 0, 0], [0, 1, 0], [0, 0, 1]], faceVertexIndices: [0, 1, 2] },
          },
        },
      ],
    }]);

    assert.equal(scene.spatial[0].matrix, undefined);
    assert.equal(scene.spatial[0].elevation, undefined);
    assert.equal(scene.elements[0].meshes.length, 0);
    const geomIssues = scene.issues.filter((issue) => issue.code === 'geometryNotWritten');
    assert.equal(geomIssues.length, 2);
  });
});
