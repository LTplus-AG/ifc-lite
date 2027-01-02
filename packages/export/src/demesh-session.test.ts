/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType } from '@ifc-lite/data';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { EntityExtractor, IfcParser } from '@ifc-lite/parser';
import { afterEach, expect, it, vi } from 'vitest';
import { DemeshSession } from './demesh-session.js';
import { applySimplifiedGeometry } from './demesh-writer.js';
import { StepExporter } from './step-exporter.js';

afterEach(() => vi.restoreAllMocks());

it('#12992 stops an in-flight simplification when the session is destroyed during the WASM wait', async () => {
  let entered!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const waiting = new Promise<void>((resolve) => { resume = resolve; });
  const waitForWasm = () => {
    entered();
    return waiting;
  };
  const init = vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
  // The revert oracle runs this against the old monolithic init path as well.
  if (typeof GeometryProcessor.prototype.ensureExtras === 'function') {
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockImplementation(waitForWasm);
  } else {
    init.mockImplementation(waitForWasm);
  }
  const dispose = vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);
  const simplify = vi.spyOn(GeometryProcessor.prototype, 'simplifyMeshes')
    .mockReturnValue({ elements: [], skipped: [] });
  const session = new DemeshSession(new Uint8Array(), { meshes: [], unitScale: 1 });

  const pending = session.simplify([1]);
  await started;
  session.destroy();
  resume();

  await expect(pending).rejects.toThrow('DemeshSession was destroyed');
  expect(simplify).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledTimes(1);
});

// #15540: the host supplies the render meshes and keeps its own edit view.
const source = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('session.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#9=IFCUNITASSIGNMENT((#91));
#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('0wall10000000000000000',$,'Original',$,$,$,$,$,$);
#11=IFCWALL('0wall20000000000000000',$,'Other',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`);

/** Both shifts stated, so these sessions with a stubbed processor never ask the engine. */
const UNMOVED = { originShift: { x: 0, y: 0, z: 0 }, wasmRtcOffset: { x: 0, y: 0, z: 0 } };

function sessionWithMeshes(bytes: Uint8Array = source) {
  const meshes: MeshData[] = [
    {
      expressId: 10,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, -1]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.5, 0.25, 0.125, 1],
    },
    {
      expressId: 11,
      positions: new Float32Array([4, 0, 0, 5, 0, 0, 4, 2, -1, 4, 0, -3]),
      normals: new Float32Array(12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.125, 0.75, 0.5, 0.875],
    },
  ];
  const processor = new GeometryProcessor();
  vi.spyOn(processor, 'ensureExtras').mockResolvedValue(undefined);
  // Only the processor is stubbed. Deliberately distinguish the local IFC
  // coordinates and winding from the render mesh, distinguish elements 10 and
  // 11 from each other, and vary coordinates by level.
  const simplify = vi.spyOn(processor, 'simplifyMeshes').mockImplementation((records, levels) => ({
    elements: records.map(render => {
      const level = levels.get(render.expressId)!;
      if (render.expressId === 10) {
        return {
          expressId: 10, level, render,
          localPositions: new Float64Array([0, 0, 0, level, 0, 0, 0, 1, 0]),
          localIndices: new Uint32Array([0, 2, 1]),
          trisBefore: 1, trisAfter: 1, cavitiesDropped: 0,
        };
      }
      return {
        expressId: render.expressId, level, render,
        localPositions: new Float64Array([10, 0, 0, 10 + level, 0, 0, 10, 3, 0, 10, 0, 4]),
        localIndices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        trisBefore: 2, trisAfter: 2, cavitiesDropped: 0,
      };
    }),
    skipped: [],
  }));
  const session = new DemeshSession(bytes.slice(), { meshes, coordinateInfo: UNMOVED, unitScale: 1, geometryProcessor: processor });
  return { session, simplify };
}

it('#15540 snapshots only current simplifications, isolated from callers and later resets', async () => {
  const { session, simplify } = sessionWithMeshes();
  expect(session.getSimplifiedGeometry()).toEqual([]);
  await session.simplify([10, 11], 2);
  const first = session.getSimplifiedGeometry();
  expect(first).toEqual([
    {
      expressId: 10,
      positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
      color: [0.5, 0.25, 0.125, 1],
    },
    {
      expressId: 11,
      positions: new Float64Array([10, 0, 0, 12, 0, 0, 10, 3, 0, 10, 0, 4]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.125, 0.75, 0.5, 0.875],
    },
  ]);

  // A JS caller can write through the read-only types. None of the returned
  // objects or arrays may alias the session's live data.
  const other = session.getSimplifiedGeometry();
  Reflect.set(other[0].positions, 3, 99);
  Reflect.set(other[0].indices, 1, 99);
  Reflect.set(other[0].color!, 0, 0);
  Reflect.set(other[0], 'expressId', 99);
  Reflect.set(other[1].positions, 3, 88);
  Reflect.set(other[1].indices, 2, 88);
  Reflect.set(other[1].color!, 1, 0);
  Reflect.set(other[1], 'expressId', 88);
  Reflect.set(other, 'length', 0);
  const current = session.getSimplifiedGeometry();
  expect(current).toEqual([
    {
      expressId: 10,
      positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
      color: [0.5, 0.25, 0.125, 1],
    },
    {
      expressId: 11,
      positions: new Float64Array([10, 0, 0, 12, 0, 0, 10, 3, 0, 10, 0, 4]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.125, 0.75, 0.5, 0.875],
    },
  ]);
  expect(simplify).toHaveBeenCalledTimes(1);

  await session.simplify([10]);
  expect(session.getSimplifiedGeometry()).toEqual([
    {
      expressId: 10,
      positions: new Float64Array([0, 0, 0, 3, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
      color: [0.5, 0.25, 0.125, 1],
    },
    {
      expressId: 11,
      positions: new Float64Array([10, 0, 0, 12, 0, 0, 10, 3, 0, 10, 0, 4]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.125, 0.75, 0.5, 0.875],
    },
  ]);

  session.reset([11]);
  expect(session.getSimplifiedGeometry()).toEqual([
    {
      expressId: 10,
      positions: new Float64Array([0, 0, 0, 3, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
      color: [0.5, 0.25, 0.125, 1],
    },
  ]);

  session.reset();
  expect(session.getSimplifiedGeometry()).toEqual([]);
  expect(first).toEqual([
    {
      expressId: 10,
      positions: new Float64Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 2, 1]),
      color: [0.5, 0.25, 0.125, 1],
    },
    {
      expressId: 11,
      positions: new Float64Array([10, 0, 0, 12, 0, 0, 10, 3, 0, 10, 0, 4]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.125, 0.75, 0.5, 0.875],
    },
  ]);
  expect(simplify).toHaveBeenCalledTimes(2);
});

it('#15540 keeps the built-in export independent of snapshot edits and clears the session on destroy', async () => {
  const { session, simplify } = sessionWithMeshes();
  await session.simplify([10], 2);
  const snapshot = session.getSimplifiedGeometry();
  Reflect.set(snapshot[0].positions, 3, 99);
  const { bytes, report } = await session.exportIfc();
  expect(report.replaced).toEqual([10]);
  expect(new TextDecoder().decode(bytes)).toContain('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,1.,0.)))');
  expect(simplify).toHaveBeenCalledTimes(1);
  session.destroy();
  expect(session.getSimplifiedGeometry()).toEqual([]);
  expect(snapshot[0].positions[3]).toBe(99);
});

it('#15540 exports the session geometry and pending edits to the same wall in one STEP file', async () => {
  const { session, simplify } = sessionWithMeshes();
  await session.simplify([10], 2);
  const parser = new IfcParser();
  const store = await parser.parseColumnar(source.slice().buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(id => store.getProperties(id));
  const editor = new StoreEditor(store, view);
  view.setAttribute(10, 'Name', 'Reviewed wall', 'Original');
  view.setProperty(10, 'Pset_WallCommon', 'IsExternal', true, PropertyValueType.Boolean);

  const report = applySimplifiedGeometry(store, editor, session.getSimplifiedGeometry());
  expect(report.replaced).toEqual([10]);
  expect(report.skipped).toEqual([]);
  const { content } = new StepExporter(store, view).export({ schema: store.schemaVersion, applyMutations: true });
  const step = new TextDecoder().decode(content);
  expect(step).toMatch(/#10=IFCWALL\('[^']+',[^,]*,'Reviewed wall',\$,\$,\$,#\d+,\$,\$\)/);
  expect(step).toContain('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,1.,0.)))');
  expect(step).toMatch(/IFCTRIANGULATEDFACESET\(#\d+,\$,\$,\(\(1,3,2\)\),\$\)/);
  expect(step).toContain('IFCCOLOURRGB($,0.5,0.25,0.125)');
  const reopened = await parser.parseColumnar(content.slice().buffer, { disableWorkerScan: true });
  const wall = reopened.getProperties(10).find(set => set.name === 'Pset_WallCommon');
  expect(wall?.properties.find(prop => prop.name === 'IsExternal')?.value).toBe(true);
  expect(simplify).toHaveBeenCalledTimes(1);
});

const sourceIfc4x3WithGeometry = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('session-dup.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);
#9=IFCUNITASSIGNMENT((#91));
#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('0wall10000000000000000',$,'Original',$,$,$,#100,$,$);
#11=IFCWALL('0wall20000000000000000',$,'Other',$,$,$,$,$,$);
#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#110));
#110=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#120));
#120=IFCEXTRUDEDAREASOLID(#130,#131,#132,2.);
#130=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#131=IFCAXIS2PLACEMENT3D(#5,$,$);
#132=IFCDIRECTION((0.,0.,1.));
#500=IFCSTYLEDITEM(#120,(#501),$);
#501=IFCSURFACESTYLE('OriginalWallStyle',.BOTH.,(#502));
#502=IFCSURFACESTYLESHADING(#503,0.);
#503=IFCCOLOURRGB($,1.,0.,0.);
ENDSEC;
END-ISO-10303-21;`);

function danglingRefs(text: string): number[] {
  const defined = new Set<number>();
  for (const m of text.matchAll(/(?:^|\n)\s*#(\d+)\s*=/g)) defined.add(+m[1]);
  const refs = new Set<number>();
  for (const m of text.matchAll(/#(\d+)/g)) refs.add(+m[1]);
  return [...refs].filter(id => !defined.has(id)).sort((a, b) => a - b);
}

it('#15540 keeps shared geometry for a pending duplicate wall and preserves IFC4X3 schema on combined export', async () => {
  const { session, simplify } = sessionWithMeshes(sourceIfc4x3WithGeometry);
  await session.simplify([10], 2);
  const parser = new IfcParser();
  const store = await parser.parseColumnar(sourceIfc4x3WithGeometry.slice().buffer, { disableWorkerScan: true });
  expect(store.schemaVersion).toBe('IFC4X3');
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);

  // Author a pending duplicate of wall #10 sharing its original Representation #100
  // (the same overlay structure duplicateInStore writes).
  const dupPoint = editor.addEntity('IfcCartesianPoint', [[1, 0, 0]]);
  const dupAxis = editor.addEntity('IfcAxis2Placement3D', [`#${dupPoint.expressId}`, null, null]);
  const dupPlacement = editor.addEntity('IfcLocalPlacement', [null, `#${dupAxis.expressId}`]);
  const dupWall = editor.addEntity('IfcWall', [
    '0dupwall00000000000000', null, 'Original (copy)', null, null, `#${dupPlacement.expressId}`, '#100', null, null,
  ]);

  const report = applySimplifiedGeometry(store, editor, session.getSimplifiedGeometry());
  expect(report.replaced).toEqual([10]);
  expect(report.skipped).toEqual([]);
  expect(report.warnings).toEqual([]);

  const { content } = new StepExporter(store, view).export({ schema: store.schemaVersion, applyMutations: true });
  const step = new TextDecoder().decode(content);
  expect(danglingRefs(step)).toEqual([]);

  const reopened = await parser.parseColumnar(content.slice().buffer, { disableWorkerScan: true });
  expect(reopened.schemaVersion).toBe('IFC4X3');
  const extractor = new EntityExtractor(reopened.source!);
  const read = (id: number) => {
    const ref = reopened.entityIndex.byId.get(id);
    return ref ? { ref, entity: extractor.extractEntity(ref) } : null;
  };

  // Duplicate wall still resolves cleanly to the original #100 -> #110 -> #120 chain
  // and keeps the original #500 -> #501 -> #502 -> #503 colour/style chain intact.
  const dupRecord = read(dupWall.expressId);
  expect(dupRecord?.ref.type.toUpperCase()).toBe('IFCWALL');
  const dupRepId = dupRecord?.entity?.attributes?.[6];
  expect(dupRepId).toBe(100);
  const dupPds = read(dupRepId as number);
  expect(dupPds?.ref.type.toUpperCase()).toBe('IFCPRODUCTDEFINITIONSHAPE');
  const dupReps = dupPds?.entity?.attributes?.[2];
  expect(Array.isArray(dupReps)).toBe(true);
  const dupShape = read((dupReps as number[])[0]);
  expect(dupShape?.ref.type.toUpperCase()).toBe('IFCSHAPEREPRESENTATION');
  const dupItems = dupShape?.entity?.attributes?.[3];
  expect(Array.isArray(dupItems)).toBe(true);
  expect(read((dupItems as number[])[0])?.ref.type.toUpperCase()).toBe('IFCEXTRUDEDAREASOLID');
  const styled = read(500);
  expect(styled?.ref.type.toUpperCase()).toBe('IFCSTYLEDITEM');
  expect(styled?.entity?.attributes?.[0]).toBe(120);
  expect(styled?.entity?.attributes?.[1]).toEqual([501]);
  expect(read(501)?.ref.type.toUpperCase()).toBe('IFCSURFACESTYLE');
  expect(read(502)?.ref.type.toUpperCase()).toBe('IFCSURFACESTYLESHADING');
  expect(read(503)?.ref.type.toUpperCase()).toBe('IFCCOLOURRGB');

  // Original wall #10 points to the new tessellated replacement.
  const wallRepId = read(10)?.entity?.attributes?.[6];
  expect(typeof wallRepId).toBe('number');
  expect(wallRepId).not.toBe(100);
  const wallPds = read(wallRepId as number);
  expect(wallPds?.ref.type.toUpperCase()).toBe('IFCPRODUCTDEFINITIONSHAPE');
  const wallReps = wallPds?.entity?.attributes?.[2];
  expect(Array.isArray(wallReps)).toBe(true);
  const wallShape = read((wallReps as number[])[0]);
  const wallItems = wallShape?.entity?.attributes?.[3];
  expect(Array.isArray(wallItems)).toBe(true);
  expect(read((wallItems as number[])[0])?.ref.type.toUpperCase()).toBe('IFCTRIANGULATEDFACESET');
  expect(simplify).toHaveBeenCalledTimes(1);
});

it('#14634 simplifies each element in the length unit of its own project', async () => {
  const merged = new TextEncoder().encode(new TextDecoder().decode(source).replace("#10=IFCWALL", `#50=IFCSITE('0site10000000000000000',$,'A',$,$,$,$,$,$,$,$,$,$,$);
#51=IFCRELAGGREGATES('0agg100000000000000000',$,$,$,#1,(#50));
#52=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cont10000000000000000',$,$,$,(#10),#50);
#101=IFCPROJECT('1proj00000000000000000',$,'Q',$,$,$,$,(#7),#109);
#109=IFCUNITASSIGNMENT((#191));
#191=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#150=IFCSITE('1site10000000000000000',$,'B',$,$,$,$,$,$,$,$,$,$,$);
#151=IFCRELAGGREGATES('1agg100000000000000000',$,$,$,#101,(#150));
#152=IFCRELCONTAINEDINSPATIALSTRUCTURE('1cont10000000000000000',$,$,$,(#11),#150);
#10=IFCWALL`));
  const mesh = (expressId: number): MeshData => ({
    expressId, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
  });
  const processor = new GeometryProcessor();
  vi.spyOn(processor, 'ensureExtras').mockResolvedValue(undefined);
  const calls: Array<{ ids: number[]; levels: number[]; unitScale?: number }> = [];
  vi.spyOn(processor, 'simplifyMeshes').mockImplementation((records, levels, options) => {
    calls.push({ ids: records.map((r) => r.expressId), levels: [...levels.keys()], unitScale: options?.unitScale });
    return {
      elements: [],
      skipped: records.map((r) => ({ expressId: r.expressId, reason: 'stub' })),
    };
  });
  const session = new DemeshSession(merged, { meshes: [mesh(10), mesh(11)], coordinateInfo: UNMOVED, geometryProcessor: processor });
  const { skipped } = await session.simplify([10, 11]);
  expect(calls).toEqual([
    { ids: [10], levels: [10], unitScale: 1 },
    { ids: [11], levels: [11], unitScale: 0.001 },
  ]);
  expect(skipped.map((s) => s.expressId)).toEqual([10, 11]);
});

it('#16107 answers an empty selection without preparing anything', async () => {
  const init = vi.spyOn(GeometryProcessor.prototype, 'init').mockRejectedValue(new Error('no engine'));
  const shared = new GeometryProcessor();
  for (const options of [{}, { geometryProcessor: shared }, { geometryProcessor: shared, meshes: [] }]) {
    await expect(new DemeshSession(source, options).simplify([])).resolves.toEqual({ renderMeshes: [], elements: [], skipped: [] });
  }
  expect(init).not.toHaveBeenCalled();
});

it('#16107 clears the supplied frame on destroy()', () => {
  const session = new DemeshSession(source, {
    meshes: [],
    coordinateInfo: { originShift: { x: 10, y: 20, z: 30 }, wasmRtcOffset: { x: 100, y: 200, z: 300 } },
  });
  expect(session.getOriginShift()).toEqual({ x: 10, y: 20, z: 30 });
  session.destroy();
  expect(session.getOriginShift()).toEqual({ x: 0, y: 0, z: 0 });
});
