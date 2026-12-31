/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EntityTableBuilder,
  IfcTypeEnum,
  PropertyTableBuilder,
  PropertyValueType,
  StringTable,
  type SpatialHierarchy,
} from '@ifc-lite/data';
import {
  IfcxWriter,
  composeFederated,
  composeIfcx,
  createLayerStack,
  extractProperties,
  type ComposedNode,
  type IfcxFile,
  type IfcxNode,
} from './index.js';

function makeFile(data: IfcxNode[]): IfcxFile {
  return {
    header: {
      id: 'perf-test',
      ifcxVersion: 'ifcx 0.1',
      dataVersion: '1.0.0',
      author: 'test',
      timestamp: '2026-01-01T00:00:00Z',
    },
    imports: [],
    schemas: {},
    data,
  };
}

function makeHierarchy(overrides: Partial<SpatialHierarchy>): SpatialHierarchy {
  return {
    project: { expressId: 1, type: IfcTypeEnum.IfcProject, name: 'Project', children: [], elements: [] },
    byStorey: new Map(),
    byBuilding: new Map(),
    bySite: new Map(),
    bySpace: new Map(),
    storeyElevations: new Map(),
    storeyHeights: new Map(),
    elementToStorey: new Map(),
    getStoreyElements: () => [],
    getStoreyByElevation: () => null,
    getContainingSpace: () => null,
    getPath: () => [],
    ...overrides,
  };
}

function countSetAdds<T>(
  t: { mock: { method: typeof import('node:test').mock.method } },
  fn: () => T,
): { result: T; adds: number } {
  const spy = t.mock.method(Set.prototype, 'add');
  const result = fn();
  return { result, adds: spy.mock.callCount() };
}

describe('IFCX large-model composition and writer performance', () => {
  it('composeIfcx backtracks a shared visited set instead of cloning per edge', (t) => {
    const depth = 120;
    const data: IfcxNode[] = [];
    for (let i = 0; i < depth; i++) {
      data.push({
        path: `node-${i}`,
        children: i + 1 < depth ? { next: `node-${i + 1}` } : undefined,
        attributes: { 'bsi::ifc::prop::Name': `Node ${i}` },
      });
    }
    const file = makeFile(data);

    const { result: composed, adds } = countSetAdds(t, () => composeIfcx(file));

    assert.equal(composed.size, depth);
    assert.equal(composed.get('node-0')?.children.get('next')?.path, 'node-1');
    assert.equal(composed.get(`node-${depth - 1}`)?.attributes.get('bsi::ifc::prop::Name'), `Node ${depth - 1}`);
    // Cloning `new Set(visited)` at each edge copies 1+2+...+(depth-1) = 7,140 entries.
    // Backtracking a single visited set stays linear in node count.
    assert.ok(adds < depth * 12, `expected linear Set.add work (< ${depth * 12}), got ${adds}`);
  });

  it('composeIfcx preserves diamond sharing and cycle breaking with backtracking', () => {
    const file = makeFile([
      { path: 'root', children: { left: 'mid-a', right: 'mid-b' } },
      { path: 'mid-a', children: { leaf: 'shared' } },
      { path: 'mid-b', children: { leaf: 'shared' } },
      { path: 'shared', attributes: { 'bsi::ifc::prop::Tag': 'S1' } },
      { path: 'cyc-a', children: { toB: 'cyc-b' } },
      { path: 'cyc-b', children: { toA: 'cyc-a' } },
    ]);

    const composed = composeIfcx(file);
    const leftLeaf = composed.get('mid-a')?.children.get('leaf');
    const rightLeaf = composed.get('mid-b')?.children.get('leaf');
    assert.equal(leftLeaf, rightLeaf);
    assert.equal(leftLeaf?.attributes.get('bsi::ifc::prop::Tag'), 'S1');
    assert.equal(composed.get('cyc-a')?.children.get('toB')?.path, 'cyc-b');
    assert.equal(composed.get('cyc-b')?.children.get('toA')?.path, 'cyc-a');
  });

  it('composeFederated resolves attribute source layers in O(1) without scanning layers.find per attribute', () => {
    const stack = createLayerStack();
    const layerCount = 16;
    const nodeCount = 60;
    const attrsPerNode = 8;

    for (let l = 0; l < layerCount; l++) {
      const nodes: IfcxNode[] = [];
      for (let n = 0; n < nodeCount; n++) {
        const attributes: Record<string, unknown> = {};
        if (l === 0) {
          for (let a = 0; a < attrsPerNode; a++) {
            attributes[`bsi::ifc::prop::Attr${a}`] = `base-${n}-${a}`;
          }
        } else if (n % layerCount === l) {
          attributes['bsi::ifc::prop::Attr0'] = `override-${l}-${n}`;
        }
        nodes.push({ path: `elem-${n}`, attributes });
      }
      stack.addLayer(makeFile(nodes), new ArrayBuffer(0), `layer-${l}`);
    }

    // `t.mock.method` does not accept Array.prototype, which is itself an array.
    const original = Object.getOwnPropertyDescriptor(Array.prototype, 'find')!;
    const restore = () => Object.defineProperty(Array.prototype, 'find', original);
    let findCalls = 0;
    Object.defineProperty(Array.prototype, 'find', {
      ...original,
      value(this: unknown[], ...args: unknown[]) { findCalls++; return Reflect.apply(original.value, this, args); },
    });
    let result: ReturnType<typeof composeFederated>;
    try {
      result = composeFederated(stack);
    } finally {
      restore();
    }

    assert.equal(result.composed.size, nodeCount);
    assert.equal(result.composed.get('elem-1')?.attributes.get('bsi::ifc::prop::Attr0'), 'override-1-1');
    assert.equal(result.composed.get('elem-1')?.attributeSources.get('bsi::ifc::prop::Attr0')?.layerName, 'layer-1');
    assert.equal(result.composed.get('elem-1')?.attributeSources.get('bsi::ifc::prop::Attr1')?.layerName, 'layer-0');
    assert.equal(findCalls, 0, `expected 0 Array.prototype.find scans during composeFederated, got ${findCalls}`);
  });

  it('IfcxWriter writes entity properties and leaf children without per-entity intermediate copies', (t) => {
    const strings = new StringTable();
    const entityBuilder = new EntityTableBuilder(121, strings);
    const propBuilder = new PropertyTableBuilder(strings);

    entityBuilder.add(1, 'IFCBUILDINGSTOREY', 'storey-guid', 'Level 0', '', '', false, false);
    const childIds: number[] = [];
    for (let i = 2; i <= 121; i++) {
      entityBuilder.add(i, 'IFCWALL', `wall-guid-${i}`, `Wall ${i}`, '', '', true, false);
      propBuilder.add({
        entityId: i,
        psetName: 'Pset_WallCommon',
        psetGlobalId: '',
        propName: 'FireRating',
        propType: PropertyValueType.String,
        value: 'REI 60',
      });
      childIds.push(i);
    }

    const entities = entityBuilder.build();
    const properties = propBuilder.build();
    const spatialHierarchy = makeHierarchy({ byStorey: new Map([[1, childIds]]) });
    const writer = new IfcxWriter({ entities, properties, spatialHierarchy, strings });

    const entriesSpy = t.mock.method(Object, 'entries');
    const exported = writer.export({ prettyPrint: false });
    const entriesCalls = entriesSpy.mock.callCount();

    const parsed = JSON.parse(exported.content) as IfcxFile;
    assert.equal(parsed.data.length, 121);
    assert.equal(exported.stats.nodeCount, 121);
    const storeyNode = parsed.data.find((n) => n.path === 'storey-guid');
    assert.equal(Object.keys(storeyNode?.children ?? {}).length, 120);
    const wallNode = parsed.data.find((n) => n.path === 'wall-guid-2');
    assert.equal(wallNode?.children, undefined);
    assert.equal(wallNode?.attributes?.['bsi::ifc::prop::Name'], 'Wall 2');
    // Previously `collectNodes` called `Object.entries(props)` for all 121 entities on top of stringifyIfcx (242 total).
    assert.ok(entriesCalls <= 125, `expected <= 125 Object.entries calls during export (stringifyIfcx only), got ${entriesCalls}`);
  });

  it('composeFederated preserves first-match provenance when duplicate layer IDs exist', () => {
    const stack = createLayerStack();
    stack.addLayer(makeFile([{ path: 'elem', attributes: { 'bsi::ifc::prop::Name': 'Base' } }]), new ArrayBuffer(0), 'weak-second');
    stack.addLayer(makeFile([{ path: 'elem', attributes: { 'bsi::ifc::prop::Name': 'Top' } }]), new ArrayBuffer(0), 'strong-first');
    const [strong, weak] = stack.getLayers();
    weak.id = strong.id;

    const result = composeFederated(stack);
    assert.equal(result.composed.get('elem')?.attributeSources.get('bsi::ifc::prop::Name')?.layerName, 'strong-first');
  });

  it('extractProperties formats standard, prefixed, and custom namespaces accurately', () => {
    const composed = new Map<string, ComposedNode>([
      ['p1', {
        path: 'p1',
        children: new Map(),
        attributes: new Map<string, unknown>([
          ['bsi::ifc::prop::FireRating', 'REI 90'],
          ['bsi::ifc::prop::ext::CustomFlag', true],
          ['vendor::acme::Code', 'A-1'],
        ]),
      }],
    ]);
    const strings = new StringTable();
    const table = extractProperties(composed, new Map([['p1', 1]]), strings);
    const sets = table.getForEntity(1);
    const byName = new Map(sets.map((s) => [s.name, s.properties]));
    assert.equal(byName.get('IFC Properties')?.[0]?.value, 'REI 90');
    assert.equal(byName.get('IFC Properties - ext')?.[0]?.value, true);
    assert.equal(byName.get('Vendor Acme')?.[0]?.value, 'A-1');
  });
});
