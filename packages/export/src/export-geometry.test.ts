/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodeInstancedShard,
  GeometryProcessor,
  type MeshData,
  type StreamingGeometryEvent,
} from '@ifc-lite/geometry';
import { DemeshSession } from './demesh-session.js';
import { parseGLBToMeshData } from './glb.js';
import { generateLod1 } from './lod1-generator.js';

const available = ['pkg/ifc-lite_bg.wasm', 'pkg-extras/ifc-lite-extras_bg.wasm']
  .every(path => existsSync(new URL(`../../wasm/${path}`, import.meta.url)));
if (!available) console.warn('#16104 export geometry tests skipped: run scripts/build-wasm.sh.');
afterEach(() => vi.restoreAllMocks());

// Eight unit cubes centred on x = 10, 13, ... in IFC metres. Derive expected
// corners from the STEP placements, independently of either mesh collector.
const ids = Array.from({ length: 8 }, (_, i) => 103 + 4 * i);
const walls = ids.map((id, i) => `#${id - 3}=IFCCARTESIANPOINT((${10 + 3 * i}.,20.,30.));
#${id - 2}=IFCAXIS2PLACEMENT3D(#${id - 3},$,$);
#${id - 1}=IFCLOCALPLACEMENT($,#${id - 2});
#${id}=IFCWALL('${String(id).padStart(22, '0')}',$,'Cube',$,$,#${id - 1},#41,$,.NOTDEFINED.);`).join('\n');
const catalogue = `#60=IFCREPRESENTATIONMAP(#21,#42);
#61=IFCWALLTYPE('0000000000000000000061',$,'Type',$,$,$,(#60),$,$,.NOTDEFINED.);`;
function fixture(products = walls, refused = false) {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('walls.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),#2);
#2=IFCUNITASSIGNMENT((#${refused ? 10 : 13}));
#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);
#11=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);
#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#41=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));
#42=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#43));
#43=IFCEXTRUDEDAREASOLID(#44,#21,#47,1.);
#44=IFCRECTANGLEPROFILEDEF(.AREA.,$,#45,1.,1.);
#45=IFCAXIS2PLACEMENT2D(#46,$);
#46=IFCCARTESIANPOINT((0.,0.));
#47=IFCDIRECTION((0.,0.,1.));
${products}
ENDSEC;
END-ISO-10303-21;`);
}

// The second project declares an offset length unit, which cannot scale a mesh.
// Use real ownership edges so the WASM pre-pass decides which jobs to refuse.
function twoProjects(withProducts = true, refuseFirst = false) {
  return fixture(`${walls}
#200=IFCPROJECT('0000000000000000000200',$,'Other',$,$,$,$,(#20),#201);
#201=IFCUNITASSIGNMENT((#${refuseFirst ? 13 : 10}));
${withProducts ? `#203=IFCWALL('0000000000000000000203',$,'A',$,$,#102,#41,$,.NOTDEFINED.);
#204=IFCWALL('0000000000000000000204',$,'B',$,$,#106,#41,$,.NOTDEFINED.);
#205=IFCRELAGGREGATES('0000000000000000000205',$,$,$,#200,(#203,#204));` : ''}`, refuseFirst);
}

function meshWorldBounds(m: MeshData): [[number, number], [number, number], [number, number]] {
  return [0, 1, 2].map(k => {
    const values = Array.from(m.positions.filter((_, i) => i % 3 === k), v => v + (m.origin?.[k] ?? 0));
    return [Math.min(...values), Math.max(...values)] as [number, number];
  }) as [[number, number], [number, number], [number, number]];
}

function wallPlacementX(expressId: number): number {
  if (expressId === 203) return 10;
  if (expressId === 204) return 13;
  return 10 + 3 * ids.indexOf(expressId);
}

function checkWalls(meshes: MeshData[], scale = 1, expectedIds: readonly number[] = ids) {
  expect(meshes.map(m => m.expressId).sort((a, b) => a - b)).toEqual([...expectedIds].sort((a, b) => a - b));
  for (const m of meshes) {
    const x = wallPlacementX(m.expressId);
    const bounds = meshWorldBounds(m);
    const expected: [[number, number], [number, number], [number, number]] = [
      [(x - 0.5) * scale, (x + 0.5) * scale],
      [30 * scale, 31 * scale],
      [-20.5 * scale, -19.5 * scale],
    ];
    for (let k = 0; k < 3; k++) {
      expect(bounds[k][0]).toBeCloseTo(expected[k][0], 5);
      expect(bounds[k][1]).toBeCloseTo(expected[k][1], 5);
    }
  }
}

function checkFallbackBoxCentres(
  fallbackMeshes: MeshData[],
  realMeshes: MeshData[],
  scale: number,
  expectedIds: readonly number[] = ids,
) {
  expect(fallbackMeshes.map(m => m.expressId).sort((a, b) => a - b)).toEqual([...expectedIds].sort((a, b) => a - b));
  const realById = new Map(realMeshes.map(m => [m.expressId, m]));
  for (const m of fallbackMeshes) {
    const x = wallPlacementX(m.expressId);
    const bounds = meshWorldBounds(m);
    const centre = bounds.map(([lo, hi]) => 0.5 * (lo + hi));
    const expectedCentre = [x * scale, 30 * scale, -20 * scale];
    for (let k = 0; k < 3; k++) {
      expect(centre[k]).toBeCloseTo(expectedCentre[k], 5);
      expect(bounds[k][0]).toBeCloseTo(expectedCentre[k] - 0.1, 5);
      expect(bounds[k][1]).toBeCloseTo(expectedCentre[k] + 0.1, 5);
    }
    const real = realById.get(m.expressId);
    expect(real).toBeDefined();
    const realBounds = meshWorldBounds(real!);
    expect(centre[0]).toBeCloseTo(0.5 * (realBounds[0][0] + realBounds[0][1]), 5);
    expect(centre[1]).toBeCloseTo(realBounds[1][0], 5);
    expect(centre[2]).toBeCloseTo(0.5 * (realBounds[2][0] + realBounds[2][1]), 5);
  }
}

// Node has no geometry workers. Reproduce their shard-only delivery when
// enabled, and run the real main-thread stream and both writers otherwise.
function workerDelivery(forcePacked = false) {
  const original = GeometryProcessor.prototype.processAdaptive;
  vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (
    this: GeometryProcessor, bytes, options,
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!forcePacked && !this.meshingSettings().enableInstancing) {
      yield* original.call(this, bytes, options);
      return;
    }
    const [mesh] = (await this.process(bytes)).meshes;
    const shard = encodeInstancedShard([{ ...mesh, origin: [0, 0, 0] }], ids.map((entityId, i) => ({
      entityId, templateIndex: 0, color: [1, 1, 1, 1],
      transform: [1, 0, 0, 3 * i, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    })));
    yield { type: 'batch', meshes: [], instancedShards: [shard], totalSoFar: ids.length };
  });
}

describe.skipIf(!available)('complete geometry exports (#16104)', () => {
  it('maps repeated occurrences to their own world bounds in the GLB', async () => {
    workerDelivery();
    const { glb, meta } = await generateLod1(fixture());
    expect(meta.status).toBe('ok');
    expect(Object.keys(meta.mapping).map(Number)).toEqual(ids);
    checkWalls(parseGLBToMeshData(glb));
  });

  it('replaces each occurrence at its original placement in the exported IFC', async () => {
    workerDelivery();
    const session = new DemeshSession(fixture());
    const reader = new GeometryProcessor({ enableInstancing: false });
    try {
      const candidates = await session.heaviest(ids.length);
      expect(candidates.map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
      await session.simplify(ids, 1);
      const { bytes, report } = await session.exportIfc();
      expect(report.replaced.sort((a, b) => a - b)).toEqual(ids);
      await reader.init();
      checkWalls((await reader.process(bytes)).meshes);
    } finally {
      reader.dispose();
      session.destroy();
    }
  });

  it('keeps shared instancing enabled after exporting flat meshes from a valid project', async () => {
    workerDelivery();
    const gp = new GeometryProcessor({ enableInstancing: true });
    const session = new DemeshSession(twoProjects(), { geometryProcessor: gp });
    const refused = new DemeshSession(fixture(walls, true), { geometryProcessor: gp });
    try {
      await gp.init();
      const ranked = await session.heaviest(20);
      expect(ranked.map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
      await session.simplify(ids, 1);
      const { bytes, report } = await session.exportIfc();
      expect(report.replaced.sort((a, b) => a - b)).toEqual(ids);
      checkWalls((await gp.process(bytes)).meshes);
      await expect(refused.heaviest(8)).rejects.toThrow(/length unit/i);
      expect(gp.meshingSettings().enableInstancing).toBe(true);
    } finally {
      refused.destroy();
      session.destroy();
      gp.dispose();
    }
  });

  it('accepts empty shards but refuses unexpected packed parts from a shared processor', async () => {
    const gp = new GeometryProcessor({ enableInstancing: false });
    const session = new DemeshSession(fixture(), { geometryProcessor: gp });
    try {
      await gp.init();
      const { meshes } = await gp.process(fixture());
      vi.spyOn(gp, 'processAdaptive').mockImplementation(async function* (): AsyncGenerator<StreamingGeometryEvent> {
        yield { type: 'batch', meshes, instancedShards: [encodeInstancedShard([], [])], totalSoFar: meshes.length };
      });
      checkWalls(await session.originalMeshesFor(ids));
    } finally {
      session.destroy();
      gp.dispose();
    }

    workerDelivery(true);
    const packed = new GeometryProcessor({ enableInstancing: false });
    const other = new DemeshSession(fixture(), { geometryProcessor: packed });
    try {
      await packed.init();
      await expect(other.heaviest(8)).rejects.toThrow(/enableInstancing: false/);
    } finally {
      other.destroy();
      packed.dispose();
    }
  });

  it('selects types across batches, preserving a pure catalogue and excluding duplicates', async () => {
    const original = GeometryProcessor.prototype.processAdaptive;
    vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (
      this: GeometryProcessor, bytes, options,
    ): AsyncGenerator<StreamingGeometryEvent> {
      for await (const e of original.call(this, bytes, options)) {
        if (e.type !== 'batch') { yield e; continue; }
        const types = e.meshes.filter(m => m.expressId === 61);
        yield { ...e, meshes: [...types, ...types.map(m => ({ ...m, geometryClass: 2, expressId: 62 }))] };
        yield { ...e, meshes: e.meshes.filter(m => m.expressId !== 61) };
      }
    });
    const library = await generateLod1(fixture(catalogue));
    expect(parseGLBToMeshData(library.glb).map(m => m.expressId)).toEqual([61]);
    const mixed = await generateLod1(fixture(catalogue + '\n' + walls));
    checkWalls(parseGLBToMeshData(mixed.glb));
  });

  it('rejects an unusable file length unit instead of writing LOD0 boxes', async () => {
    await expect(generateLod1(fixture(walls, true))).rejects.toThrow(/length unit/i);
  });

  it('rejects an unusable file length unit even when meshing fails before unitRefused', async () => {
    await expect(generateLod1(fixture(walls, true), { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const brokenAssignment = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false)).replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#999));'),
    );
    await expect(generateLod1(brokenAssignment, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const streamConflict = new Error('GeometryProcessor processStreaming cannot start while another stream is running');
    vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(() => {
      throw streamConflict;
    });
    await expect(generateLod1(fixture(walls, true))).rejects.toMatchObject({
      message: expect.stringMatching(/length unit/i),
      cause: streamConflict,
    });
  });

  it('rejects mixed-project files when meshing fails before unitRefused instead of writing fallback boxes', async () => {
    await expect(generateLod1(twoProjects(), { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
    await expect(generateLod1(twoProjects(true, true), { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const { meta, glb } = await generateLod1(twoProjects(true, true));
    expect(meta.status).toBe('degraded');
    expect(meta.notes.join(' ')).toMatch(/length unit/i);
    expect(meta.failedElements).toEqual(ids);
    expect(meta.fallback).toBeUndefined();
    expect(parseGLBToMeshData(glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual([203, 204]);

    const streamConflict = new Error('GeometryProcessor processStreaming cannot start while another stream is running');
    vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (): AsyncGenerator<StreamingGeometryEvent> {
      yield { type: 'start', totalEstimate: 1 };
      throw streamConflict;
    });
    await expect(generateLod1(twoProjects())).rejects.toMatchObject({
      message: expect.stringMatching(/length unit/i),
      cause: streamConflict,
    });
  });

  it('still falls back to LOD0 boxes on forced meshing failure when length units are usable', async () => {
    const siNormal = await generateLod1(fixture());
    const { glb, meta } = await generateLod1(fixture(), { __forceMeshingErrorForTest: true });
    expect(meta.status).toBe('degraded');
    expect(meta.fallback).toBe('boxes_from_lod0');
    expect(meta.failedElements).toEqual(ids);
    checkFallbackBoxCentres(parseGLBToMeshData(glb), parseGLBToMeshData(siNormal.glb), 1);

    const feetFixture = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'FOOT',#12);",
        )
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#13);',
        ),
    );
    const feetNormal = await generateLod1(feetFixture);
    const feetFallback = await generateLod1(feetFixture, { __forceMeshingErrorForTest: true });
    expect(feetFallback.meta.status).toBe('degraded');
    expect(feetFallback.meta.fallback).toBe('boxes_from_lod0');
    expect(feetFallback.meta.failedElements).toEqual(ids);
    checkFallbackBoxCentres(parseGLBToMeshData(feetFallback.glb), parseGLBToMeshData(feetNormal.glb), 0.3048);
  });

  it('rejects a broken unit assignment with a bare integer member instead of emitting fallback boxes', async () => {
    const brokenWithBareInt = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false)).replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#999,13));'),
    );
    await expect(generateLod1(brokenWithBareInt)).rejects.toThrow(/length unit/i);
    await expect(generateLod1(brokenWithBareInt, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const recoveredWithRef = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false)).replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#999,#13));'),
    );
    const normal = await generateLod1(recoveredWithRef);
    expect(normal.meta.status).toBe('ok');
    checkWalls(parseGLBToMeshData(normal.glb));
    const fallback = await generateLod1(recoveredWithRef, { __forceMeshingErrorForTest: true });
    expect(fallback.meta.status).toBe('degraded');
    expect(fallback.meta.fallback).toBe('boxes_from_lod0');
    expect(parseGLBToMeshData(fallback.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
  });

  it('fails closed when the parser cannot confirm a project length unit before meshing', async () => {
    const deeplyWrapped = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'CUSTOM',#12);",
        )
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          `#12=IFCMEASUREWITHUNIT(${'IFCLENGTHMEASURE('.repeat(120)}0.3048${')'.repeat(120)},#13);`,
        ),
    );
    await expect(generateLod1(deeplyWrapped, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const omittedAssignment = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace("#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),#2);", "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),$);"),
    );
    await expect(generateLod1(omittedAssignment, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
  });

  it('rejects post-meshing GLB assembly failure when project length units are unconfirmed', async () => {
    const omittedAssignment = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace("#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),#2);", "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#20),$);"),
    );
    const spy = vi.spyOn(GeometryProcessor.prototype, 'exportGlbFromMeshes').mockReturnValueOnce(null);
    await expect(generateLod1(omittedAssignment)).rejects.toThrow(/length unit/i);
    expect(spy).toHaveBeenCalledTimes(1);

    const deeplyWrapped = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'CUSTOM',#12);",
        )
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          `#12=IFCMEASUREWITHUNIT(${'IFCLENGTHMEASURE('.repeat(120)}0.3048${')'.repeat(120)},#13);`,
        ),
    );
    spy.mockClear();
    spy.mockReturnValueOnce(null);
    await expect(generateLod1(deeplyWrapped)).rejects.toThrow(/length unit/i);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('falls back to accurately scaled LOD0 boxes for chained zero-offset conversion units', async () => {
    const chainedZeroOffset = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'TRIPLE',#12,0.);",
        )
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          "#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(3.),#14);\n#14=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'BASE',#15,0.);\n#15=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#13);",
        ),
    );
    const normal = await generateLod1(chainedZeroOffset);
    expect(normal.meta.status).toBe('ok');
    const normalMeshes = parseGLBToMeshData(normal.glb);
    checkWalls(normalMeshes, 0.9144);

    const fallback = await generateLod1(chainedZeroOffset, { __forceMeshingErrorForTest: true });
    expect(fallback.meta.status).toBe('degraded');
    expect(fallback.meta.fallback).toBe('boxes_from_lod0');
    expect(fallback.meta.failedElements).toEqual(ids);
    const fallbackMeshes = parseGLBToMeshData(fallback.glb);
    checkFallbackBoxCentres(fallbackMeshes, normalMeshes, 0.9144);
    const firstBox = fallbackMeshes.find(m => m.expressId === ids[0])!;
    const firstCentre = meshWorldBounds(firstBox).map(([lo, hi]) => 0.5 * (lo + hi));
    expect(firstCentre[0]).toBeCloseTo(9.144, 5);
    expect(firstCentre[1]).toBeCloseTo(27.432, 5);
    expect(firstCentre[2]).toBeCloseTo(-18.288, 5);
  });

  it('rejects non-metre SI length units directly and through conversion chains before LOD0 box fallback', async () => {
    const directInvalidSi = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);'),
    );
    await expect(generateLod1(directInvalidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const laterProjectInvalidSi = new TextEncoder().encode(
      new TextDecoder().decode(twoProjects())
        .replace('#201=IFCUNITASSIGNMENT((#10));', '#201=IFCUNITASSIGNMENT((#202));\n#202=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);'),
    );
    await expect(generateLod1(laterProjectInvalidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const conversionInvalidSi = new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'CUSTOM',#12);",
        )
        .replace('#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);'),
    );
    await expect(generateLod1(conversionInvalidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const namedConversionInvalidSi = new TextEncoder().encode(
      new TextDecoder().decode(conversionInvalidSi).replace("'CUSTOM'", "'FOOT'"),
    );
    await expect(generateLod1(namedConversionInvalidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const wrongKindFactorInvalidSi = new TextEncoder().encode(
      new TextDecoder().decode(conversionInvalidSi)
        .replace('#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);', '#12=IFCQUANTITYLENGTH(IFCLENGTHMEASURE(0.9144),#13);'),
    );
    await expect(generateLod1(wrongKindFactorInvalidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const wrongKindFactorValidSi = new TextEncoder().encode(
      new TextDecoder().decode(wrongKindFactorInvalidSi)
        .replace('#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'),
    );
    await expect(generateLod1(wrongKindFactorValidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const intermediateNonLengthComponent = new TextEncoder().encode(
      new TextDecoder().decode(namedConversionInvalidSi)
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          "#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#14);\n#14=IFCCONVERSIONBASEDUNIT(#11,.AREAUNIT.,'X',#15);\n#15=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.),#13);",
        ),
    );
    await expect(generateLod1(intermediateNonLengthComponent, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const intermediateNonLengthValidSi = new TextEncoder().encode(
      new TextDecoder().decode(intermediateNonLengthComponent)
        .replace('#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.FOOT.);', '#13=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'),
    );
    await expect(generateLod1(intermediateNonLengthValidSi, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);

    const cyclicNamedConversion = new TextEncoder().encode(
      new TextDecoder().decode(namedConversionInvalidSi)
        .replace('#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);', '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#10);'),
    );
    await expect(generateLod1(cyclicNamedConversion, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
  });

  it('explains why a refused file cannot be simplified', async () => {
    const session = new DemeshSession(fixture(walls, true));
    try {
      await expect(session.heaviest(8)).rejects.toThrow(/length unit/i);
    } finally {
      session.destroy();
    }
  });

  it('keeps valid projects and reports the missing IDs on partial unit refusal', async () => {
    const { meta, glb } = await generateLod1(twoProjects());
    expect(meta.status).toBe('degraded');
    expect(meta.notes.join(' ')).toMatch(/length unit/i);
    expect(meta.failedElements).toEqual([203, 204]);
    expect(meta.fallback).toBeUndefined();
    checkWalls(parseGLBToMeshData(glb));
  });

  it('keeps the original failure instead of writing fallback boxes after unit refusal', async () => {
    const failure = new Error('Meshing stopped mid-stream');
    const original = GeometryProcessor.prototype.processAdaptive;
    vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (
      this: GeometryProcessor, bytes, options,
    ): AsyncGenerator<StreamingGeometryEvent> {
      for await (const event of original.call(this, bytes, options)) {
        yield event;
        if (event.type === 'batch') throw failure;
      }
    });
    await expect(generateLod1(twoProjects())).rejects.toMatchObject({
      message: expect.stringMatching(/length unit/i),
      cause: failure,
    });
  });

  it('preserves session destruction after a partial unit refusal', async () => {
    const gp = new GeometryProcessor({ enableInstancing: false });
    const session = new DemeshSession(twoProjects(), { geometryProcessor: gp });
    try {
      await gp.init();
      const stream = gp.processAdaptive.bind(gp);
      vi.spyOn(gp, 'processAdaptive').mockImplementation(async function* (bytes, options) {
        for await (const event of stream(bytes, options)) {
          yield event;
          if (event.type === 'unitRefused') session.destroy();
        }
      });
      await expect(session.heaviest(20)).rejects.toThrow('DemeshSession was destroyed');
    } finally {
      session.destroy();
      gp.dispose();
    }
  });

  it('returns ok when a refused project has no products and degrades when it does', async () => {
    // In a multi-project file where the refused project owns zero scheduled products,
    // geometry streaming suppresses the partial unitRefused false alarm (#16111).
    // Every product in the file belongs to the valid project and exports cleanly,
    // so nothing is missing from the GLB and status is 'ok'.
    const { meta, glb } = await generateLod1(twoProjects(false));
    expect(meta.status).toBe('ok');
    expect(meta.failedElements).toEqual([]);
    expect(meta.notes).toEqual([]);
    expect(meta.fallback).toBeUndefined();
    checkWalls(parseGLBToMeshData(glb));

    // As soon as the refused project owns products, streaming emits partial unitRefused:
    // LOD1 must degrade with the unit-refusal note and emit zero fallback boxes.
    const refusedWithProducts = await generateLod1(twoProjects(true));
    expect(refusedWithProducts.meta.status).toBe('degraded');
    expect(refusedWithProducts.meta.failedElements).toEqual([203, 204]);
    expect(refusedWithProducts.meta.notes.join(' ')).toMatch(/length unit/i);
    expect(refusedWithProducts.meta.fallback).toBeUndefined();
    checkWalls(parseGLBToMeshData(refusedWithProducts.glb));
  });

  it('warns once about the refused project even when simplification follows ranking', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = new DemeshSession(twoProjects());
    try {
      const ranked = await session.heaviest(20);
      expect(ranked.map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
      const result = await session.simplify([ids[0], 203]);
      expect(result.elements.map(m => m.expressId)).toEqual([ids[0]]);
      expect(result.skipped.map(m => m.expressId)).toEqual([203]);
      const warnings = warn.mock.calls.map(args => args.join(' ')).filter(text => text.includes('DemeshSession'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/leaves out elements.*length unit/i);
    } finally {
      session.destroy();
    }
  });

  it('also warns when the first project is refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = new DemeshSession(twoProjects(true, true));
    try {
      const ranked = await session.heaviest(20);
      expect(ranked.map(m => m.expressId).sort((a, b) => a - b)).toEqual([203, 204]);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/DemeshSession.*leaves out elements.*length unit/i));
    } finally {
      session.destroy();
    }
  });

  it('refuses GPU parametric parts alongside flat meshes from a shared processor', async () => {
    const gp = new GeometryProcessor({ enableInstancing: false, gpuParametric: true });
    const session = new DemeshSession(fixture(), { geometryProcessor: gp });
    try {
      await gp.init();
      const { meshes } = await gp.process(fixture());
      vi.spyOn(gp, 'processAdaptive').mockImplementation(async function* (): AsyncGenerator<StreamingGeometryEvent> {
        yield {
          type: 'batch', meshes, totalSoFar: meshes.length + 1,
          gpuParametricBlobs: [new ArrayBuffer(16)], gpuParametricItems: 1,
        };
      });
      await expect(session.heaviest(8)).rejects.toThrow(/gpuParametric: false/);
    } finally {
      session.destroy();
      gp.dispose();
    }
  });
});
