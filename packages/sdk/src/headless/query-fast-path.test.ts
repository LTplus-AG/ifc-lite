/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression and equivalence tests for headless query count(), pagination
 * (limit/offset), unfiltered product enumeration, and storey() resolution.
 *
 * Uses only public entry points present on main so the test-revert oracle
 * can load and run this file against unpatched main.
 */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, buildIfcxDataStore, parseIfcx, type IfcDataStore } from '@ifc-lite/parser';
import { createBimContext, type BimContext, type EntityData, type EntityRef, type QueryDescriptor } from '../index.js';
import { HeadlessBackend, openModel } from '../headless.js';
import { isProductType, expandTypes } from './backend-query.js';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';

/** Independent slow reference matching main's full-scan entities() + slice(). */
function slowReferenceEntities(
  store: IfcDataStore,
  backend: HeadlessBackend,
  descriptor: QueryDescriptor,
): EntityData[] {
  const requested = descriptor.types && descriptor.types.length > 0
    ? expandTypes(descriptor.types, store.schemaVersion)
    : null;
  const rows: EntityData[] = [];
  for (const { expressId, type } of iterateEffectiveEntityIds(store, backend.getMutationView(), requested ?? undefined)) {
    if (!requested && !isProductType(type)) continue;
    const data = backend.query.entityData({ modelId: 'm', expressId });
    if (data) rows.push(data);
  }
  let out = rows;
  if (descriptor.offset != null) {
    if (!Number.isFinite(descriptor.offset) || descriptor.offset < 0) throw new Error(`Invalid offset: ${descriptor.offset}`);
    if (descriptor.offset > 0) out = out.slice(descriptor.offset);
  }
  if (descriptor.limit != null) {
    if (!Number.isFinite(descriptor.limit) || descriptor.limit < 0) throw new Error(`Invalid limit: ${descriptor.limit}`);
    out = out.slice(0, descriptor.limit);
  }
  return out;
}

/** Independent slow reference matching QueryNamespace.storey() walk via entityData + related. */
function slowReferenceStorey(backend: HeadlessBackend, ref: EntityRef): EntityData | null {
  let current = backend.query.entityData(ref);
  const visited = new Set<string>();
  while (current) {
    const key = `${current.ref.modelId}:${current.ref.expressId}`;
    if (visited.has(key)) break;
    visited.add(key);
    if (current.type === 'IfcBuildingStorey') return current;
    const contained = backend.query.related(current.ref, 'IfcRelContainedInSpatialStructure', 'inverse');
    let next = contained.length > 0 ? backend.query.entityData(contained[0]) : null;
    if (!next) {
      const agg = backend.query.related(current.ref, 'IfcRelAggregates', 'inverse');
      const nest = backend.query.related(current.ref, 'IfcRelNests', 'inverse');
      const first = agg[0] ?? nest[0];
      next = first ? backend.query.entityData(first) : null;
    }
    current = next;
  }
  return null;
}

async function parseStep(step: string): Promise<{ store: IfcDataStore; backend: HeadlessBackend; bim: BimContext }> {
  const bytes = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
  const backend = new HeadlessBackend(store, 'test.ifc', 'm');
  const bim = createBimContext({ backend });
  return { store, backend, bim };
}

function buildStepWithPointsAndWalls(wallCount: number, pointCount: number, schema: 'IFC2X3' | 'IFC4' = 'IFC4'): string {
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('t.ifc','',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
    "#2=IFCBUILDING('0000000000000000000002',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);",
    "#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
    "#4=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#1,(#2));",
    "#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#2,(#3));",
  ];
  let nextId = 10;
  for (let i = 0; i < pointCount; i++) {
    lines.push(`#${nextId++}=IFCCARTESIANPOINT((${i}.0,0.0,0.0));`);
  }
  const wallIds: number[] = [];
  for (let i = 0; i < wallCount; i++) {
    const id = nextId++;
    wallIds.push(id);
    const gid = `W${String(i).padStart(21, '0')}`;
    lines.push(`#${id}=IFCWALL('${gid}',$,'Wall ${i}',$,$,$,$,$);`);
  }
  if (wallIds.length > 0) {
    lines.push(`#${nextId++}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000099',$,$,$,(${wallIds.map(id => `#${id}`).join(',')}),#3);`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');
  return lines.join('\n');
}

describe('headless query fast paths — work-count regressions (fail on main)', () => {
  it('limit(n) only materialises EntityNodes for the requested window', async () => {
    const { store, bim } = await parseStep(buildStepWithPointsAndWalls(80, 400));
    const spy = vi.spyOn(store.entities, 'getGlobalId');
    try {
      const page = bim.query().offset(5).limit(7).toArray();
      expect(page).toHaveLength(7);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(7);
    } finally {
      spy.mockRestore();
    }
  });

  it('unfiltered toArray() skips non-product STEP type buckets', async () => {
    const { store, bim } = await parseStep(buildStepWithPointsAndWalls(20, 300));
    const byTypeGet = vi.spyOn(store.entityIndex.byType, 'get');
    const byTypeIter = vi.spyOn(store.entityIndex.byType, Symbol.iterator);
    try {
      const all = bim.query().toArray();
      expect(all).toHaveLength(23);
      // Must not iterate all byType buckets or look up IFCCARTESIANPOINT.
      expect(byTypeIter).not.toHaveBeenCalled();
      expect(byTypeGet.mock.calls.some(([type]) => type === 'IFCCARTESIANPOINT')).toBe(false);
    } finally {
      byTypeGet.mockRestore();
      byTypeIter.mockRestore();
    }
  });

  it('containedIn() and storey() read one direction of the relationships and no names of related elements', async () => {
    const { store, bim } = await parseStep(buildStepWithPointsAndWalls(60, 100));
    const walls = bim.query().byType('IfcWall').toArray();
    const forward = vi.spyOn(store.relationships.forward, 'getEdges');
    const names = vi.spyOn(store.entities, 'getName');
    try {
      expect(walls.every((w) => bim.containedIn(w.ref)?.name === 'Level 1')).toBe(true);
      expect(walls.every((w) => bim.storey(w.ref)?.name === 'Level 1')).toBe(true);
      expect(forward).not.toHaveBeenCalled();
      const perWall = names.mock.calls.length / walls.length;
      expect(perWall).toBeLessThanOrEqual(3); // containedIn: the storey. storey: the wall and the storey.
    } finally {
      forward.mockRestore();
      names.mockRestore();
    }
  });
});

describe('headless query fast paths — equivalence against slow reference', () => {
  it('matches pagination bounds, errors, and chained calls (empty, one, many, limit 0/negative/large, offset)', async () => {
    for (const wallCount of [0, 1, 15]) {
      const { store, backend, bim } = await parseStep(buildStepWithPointsAndWalls(wallCount, 20));
      const descriptors: QueryDescriptor[] = [
        {},
        { limit: 0 },
        { limit: 1 },
        { limit: 5 },
        { limit: 1000 },
        { limit: 2.9 },
        { offset: 0 },
        { offset: 2 },
        { offset: 2.9 },
        { offset: 1000 },
        { offset: 2, limit: 0 },
        { offset: 2, limit: 4 },
        { offset: 100, limit: 5 },
        { types: ['IfcWall'] },
        { types: ['IfcWall'], offset: 1, limit: 3 },
        { types: ['IfcDoor'] },
      ];
      for (const d of descriptors) {
        const expected = slowReferenceEntities(store, backend, d);
        let q = bim.query();
        if (d.types) q = q.byType(...d.types);
        if (d.offset !== undefined) q = q.offset(d.offset);
        if (d.limit !== undefined) q = q.limit(d.limit);
        expect(q.toArray()).toEqual(expected);
        expect(q.count()).toBe(expected.length);
        expect(q.refs()).toEqual(expected.map((e) => e.ref));
        // first() preserves the builder's existing limit across chained calls.
        const first = q.first();
        const expectedFirst = slowReferenceEntities(store, backend, { ...d, limit: 1 })[0] ?? null;
        expect(first).toEqual(expectedFirst);
        expect(q.toArray()).toEqual(expected);
      }

      // Invalid offset / limit throw on both toArray() and count().
      for (const bad of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(() => bim.query().limit(bad).toArray()).toThrow(/Invalid limit/);
        expect(() => bim.query().limit(bad).count()).toThrow(/Invalid limit/);
        expect(() => bim.query().offset(bad).toArray()).toThrow(/Invalid offset/);
        expect(() => bim.query().offset(bad).count()).toThrow(/Invalid offset/);
      }
    }
  });

  it('matches slow reference across unsaved creates, deletes, retypes (including non-product <-> product), and undo', async () => {
    const { store, backend, bim } = await parseStep(buildStepWithPointsAndWalls(4, 3));
    const view = backend.getOrCreateMutationView();

    const checkAll = () => {
      for (const d of [{}, { limit: 3 }, { offset: 2, limit: 4 }, { types: ['IfcWall'] }, { types: ['IfcSlab'] }, { types: ['IfcColumn'] }]) {
        const expected = slowReferenceEntities(store, backend, d);
        let q = bim.query();
        if (d.types) q = q.byType(...d.types);
        if (d.offset !== undefined) q = q.offset(d.offset);
        if (d.limit !== undefined) q = q.limit(d.limit);
        expect(q.toArray()).toEqual(expected);
        expect(q.count()).toBe(expected.length);
      }
    };

    checkAll();

    // 1. Add a brand-new product class absent from the source file (IfcSlab) and an existing class (IfcWall).
    const newSlab = bim.store.addEntity('m', { type: 'IfcSlab', attributes: ['S000000000000000000001', null, 'New Slab', null, null, null, null, null, '.FLOOR.'] });
    const newWall = bim.store.addEntity('m', { type: 'IfcWall', attributes: ['W000000000000000000099', null, 'New Wall', null, null, null, null, null] });
    checkAll();

    // 2. Delete a source wall and a created-then-deleted entity.
    const transient = bim.store.addEntity('m', { type: 'IfcColumn', attributes: ['C000000000000000000001', null, 'Temp Col', null, null, null, null, null] });
    view.deleteEntity(transient.expressId);
    view.deleteEntity(13); // first wall
    checkAll();

    // 3. Retype product -> another product class (not in source) and product -> non-product.
    view.setEntityType(14, 'IfcColumn', null, 'IfcWall');
    view.setEntityType(15, 'IfcWallType', null, 'IfcWall');
    // Retype a created entity too.
    view.setEntityType(newWall.expressId, 'IfcBeam', null, 'IfcWall');
    checkAll();

    // 4. Retype a non-product source entity (#10 IfcCartesianPoint) into a product (must keep exact source-bucket order!).
    view.setEntityType(10, 'IfcBuildingElementProxy', null, 'IfcCartesianPoint');
    checkAll();

    // 5. Also verify newSlab is present.
    expect(bim.query().byType('IfcSlab').toArray().map((e) => e.ref.expressId)).toContain(newSlab.expressId);
  });

  it('storey() matches slow reference across direct, space, aggregate, nests, self, building-first, unreachable, dangling, cycles, and live edits', async () => {
    const step = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('s.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCBUILDING('0000000000000000000002',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'Unreachable',$,$,$,$,$,.ELEMENT.,3.);
#5=IFCSPACE('0000000000000000000005',$,'Room 1',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#10=IFCWALL('0000000000000000000010',$,'DirectWall',$,$,$,$,$);
#11=IFCBUILDINGELEMENTPART('0000000000000000000011',$,'AggPart',$,$,$,$,$);
#12=IFCBUILDINGELEMENTPART('0000000000000000000012',$,'NestPart',$,$,$,$,$);
#13=IFCFURNISHINGELEMENT('0000000000000000000013',$,'InSpace',$,$,$,$,$);
#14=IFCWALL('0000000000000000000014',$,'InBuildingAndAggInWall',$,$,$,$,$);
#15=IFCWALL('0000000000000000000015',$,'InUnreachableStorey',$,$,$,$,$);
#16=IFCWALL('0000000000000000000016',$,'CycleA',$,$,$,$,$);
#17=IFCWALL('0000000000000000000017',$,'CycleB',$,$,$,$,$);
#18=IFCWALL('0000000000000000000018',$,'DanglingContainedFallbackAgg',$,$,$,$,$);
#20=IFCRELAGGREGATES('0000000000000000000020',$,$,$,#1,(#2));
#21=IFCRELAGGREGATES('0000000000000000000021',$,$,$,#2,(#3));
#22=IFCRELAGGREGATES('0000000000000000000022',$,$,$,#3,(#5));
#23=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000023',$,$,$,(#10),#3);
#24=IFCRELAGGREGATES('0000000000000000000024',$,$,$,#10,(#11,#14,#18));
#25=IFCRELNESTS('0000000000000000000025',$,$,$,#10,(#12));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#13),#5);
#27=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000027',$,$,$,(#14),#2);
#28=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000028',$,$,$,(#15),#4);
#29=IFCRELAGGREGATES('0000000000000000000029',$,$,$,#16,(#17));
#30=IFCRELAGGREGATES('0000000000000000000030',$,$,$,#17,(#16));
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000031',$,$,$,(#18),#9999);
ENDSEC;END-ISO-10303-21;`;
    const { backend, bim } = await parseStep(step);
    const ids = [1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 17, 18, 9999];
    for (const expressId of ids) {
      const ref = { modelId: 'm', expressId };
      expect(bim.storey(ref), `storey(#${expressId})`).toEqual(slowReferenceStorey(backend, ref));
    }
    expect(bim.storey({ modelId: 'm', expressId: 3 })?.name).toBe('Ground');
    expect(bim.storey({ modelId: 'm', expressId: 10 })?.name).toBe('Ground');
    expect(bim.storey({ modelId: 'm', expressId: 11 })?.name).toBe('Ground');
    expect(bim.storey({ modelId: 'm', expressId: 12 })?.name).toBe('Ground');
    expect(bim.storey({ modelId: 'm', expressId: 13 })?.name).toBe('Ground');
    expect(bim.storey({ modelId: 'm', expressId: 14 })).toBeNull();
    expect(bim.storey({ modelId: 'm', expressId: 15 })?.name).toBe('Unreachable');
    expect(bim.storey({ modelId: 'm', expressId: 16 })).toBeNull();
    expect(bim.storey({ modelId: 'm', expressId: 18 })?.name).toBe('Ground');

    // Each answer is a new object.
    const s = bim.storey({ modelId: 'm', expressId: 10 })!;
    s.name = 'MutatedByCaller';
    expect(bim.storey({ modelId: 'm', expressId: 10 })?.name).toBe('Ground');

    // Live edit: rename storey -> storey() reflects edited name; clearing the overlay restores original.
    bim.mutate.setAttribute({ modelId: 'm', expressId: 3 }, 'Name', 'Renamed Floor');
    expect(bim.storey({ modelId: 'm', expressId: 10 })?.name).toBe('Renamed Floor');
    backend.getOrCreateMutationView().clear();
    expect(bim.storey({ modelId: 'm', expressId: 10 })?.name).toBe('Ground');
  });

  it('lists a retyped record number as often as the file repeats it', async () => {
    const step = buildStepWithPointsAndWalls(0, 0).replace('ENDSEC;\nEND-ISO', "#500=IFCCARTESIANPOINT((0.,0.,0.));\n#500=IFCWALL('0000000000000000000500',$,'W',$,$,$,$,$);\nENDSEC;\nEND-ISO");
    const { backend, bim } = await parseStep(step);
    backend.getOrCreateMutationView().setEntityType(500, 'IfcColumn', null, 'IfcWall');
    expect(bim.query().refs().filter((r) => r.expressId === 500)).toHaveLength(2);
    expect(bim.query().count()).toBe(bim.query().toArray().length);
  });

  it('follows a relationship by the class last declared for its record number', async () => {
    const step = buildStepWithPointsAndWalls(0, 0).replace('ENDSEC;\nEND-ISO', [
      "#500=IFCWALL('0000000000000000000500',$,'W',$,$,$,$,$);",
      "#501=IFCBUILDINGSTOREY('0000000000000000000501',$,'Second',$,$,$,$,$,.ELEMENT.,0.);",
      "#502=IFCRELAGGREGATES('0000000000000000000502',$,$,$,#3,(#500));",
      "#502=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000502',$,$,$,(#500),#501);",
      'ENDSEC;\nEND-ISO',
    ].join('\n'));
    const { bim } = await parseStep(step);
    const ref = { modelId: 'm', expressId: 500 };
    expect(bim.storey(ref)?.name).toBe('Level 1');
    expect(bim.storey(ref)).toEqual(bim.containedIn(ref));
  });

  it('asks a wrapped backend for every answer', async () => {
    const { backend } = await parseStep(buildStepWithPointsAndWalls(3, 0));
    const query = { ...backend.query, entities: () => [], entityData: () => null, related: () => [] };
    const bim = createBimContext({ backend: { ...backend, subscribe: () => () => {}, query } });
    expect(bim.query().count()).toBe(0);
    expect(bim.storey({ modelId: 'm', expressId: 3 })).toBeNull();
  });

  it('works across IFC2X3, IFC4, IFCX (tabular), and multiple concurrent models', async () => {
    const m2x3 = await openModel(new TextEncoder().encode(buildStepWithPointsAndWalls(5, 10, 'IFC2X3')), { modelId: 'm2x3', disableWorkerScan: true });
    const m4 = await openModel(new TextEncoder().encode(buildStepWithPointsAndWalls(8, 10, 'IFC4')), { modelId: 'm4', disableWorkerScan: true });
    try {
      expect(m2x3.bim.query().count()).toBe(8);
      expect(m4.bim.query().count()).toBe(11);
      expect(m2x3.bim.query().limit(2).toArray().every((e) => e.ref.modelId === 'm2x3')).toBe(true);
      expect(m4.bim.query().limit(2).toArray().every((e) => e.ref.modelId === 'm4')).toBe(true);
    } finally {
      m2x3.close();
      m4.close();
    }

    // Reopening a model under the same modelId after close sees fresh data.
    const reopened = await openModel(new TextEncoder().encode(buildStepWithPointsAndWalls(2, 5, 'IFC4')), { modelId: 'm4', disableWorkerScan: true });
    try {
      expect(reopened.bim.query().count()).toBe(5);
    } finally {
      reopened.close();
    }

    // IFCX (tabular store with empty STEP byType) preserves exact row order and count.
    const ifcxJson = JSON.stringify({
      header: { id: 'test.ifcx', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
      imports: [],
      schemas: {},
      data: [
        { path: 'root', children: { WallA: 'wall-a', WallB: 'wall-b' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' } } },
        { path: 'wall-a', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'Wall A' } },
        { path: 'wall-b', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'Wall B' } },
      ],
    });
    const ifcxBuf = new TextEncoder().encode(ifcxJson).buffer as ArrayBuffer;
    const ifcxParsed = await parseIfcx(ifcxBuf);
    const ifcxStore = buildIfcxDataStore(ifcxParsed, ifcxBuf);
    expect(ifcxStore.entityIndex.byType.size).toBe(0);
    const ifcxBackend = new HeadlessBackend(ifcxStore, 'test.ifcx', 'ifcx');
    const ifcxBim = createBimContext({ backend: ifcxBackend });
    const ifcxAll = ifcxBim.query().toArray();
    expect(ifcxAll.length).toBeGreaterThanOrEqual(2);
    expect(ifcxBim.query().count()).toBe(ifcxAll.length);
    expect(ifcxBim.query().offset(1).limit(1).toArray()).toEqual(ifcxAll.slice(1, 2));
    expect(ifcxBim.query().offset(1).limit(1).count()).toBe(1);
    expect(ifcxBim.query().byType('IfcWall').count()).toBe(ifcxBim.query().byType('IfcWall').toArray().length);
  });
});
