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

function checkWalls(meshes: MeshData[]) {
  expect(meshes.map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
  for (const m of meshes) {
    const x = 10 + 3 * ids.indexOf(m.expressId);
    const bounds = [0, 1, 2].map(k => {
      const values = Array.from(m.positions.filter((_, i) => i % 3 === k), v => v + (m.origin?.[k] ?? 0));
      return [Math.min(...values), Math.max(...values)];
    });
    expect(bounds).toEqual([[x - 0.5, x + 0.5], [30, 31], [-20.5, -19.5]]);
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
    const { glb, meta } = await generateLod1(fixture(), { __forceMeshingErrorForTest: true });
    expect(meta.status).toBe('degraded');
    expect(meta.fallback).toBe('boxes_from_lod0');
    expect(meta.failedElements).toEqual(ids);
    expect(parseGLBToMeshData(glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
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

  it('matches geometry admission for chained zero-offset and non-zero-offset conversion length units', async () => {
    const buildChainedOffsetUnit = (offset: string) => new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          `#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'TRIPLE',#14,${offset});
#14=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(3.),#15);
#15=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'BASE',#16);
#16=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#13);`,
        ),
    );

    const usableChain = buildChainedOffsetUnit('0.');
    const normal = await generateLod1(usableChain);
    expect(normal.meta.status).toBe('ok');
    expect(Object.keys(normal.meta.mapping).map(Number).sort((a, b) => a - b)).toEqual(ids);
    expect(parseGLBToMeshData(normal.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);

    const fallback = await generateLod1(usableChain, { __forceMeshingErrorForTest: true });
    expect(fallback.meta.status).toBe('degraded');
    expect(fallback.meta.fallback).toBe('boxes_from_lod0');
    expect(fallback.meta.failedElements).toEqual(ids);
    expect(parseGLBToMeshData(fallback.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);

    const unusableChain = buildChainedOffsetUnit('5.');
    await expect(generateLod1(unusableChain)).rejects.toThrow(/length unit/i);
    await expect(generateLod1(unusableChain, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
  });

  it('refuses a later project with a typed-wrapped LENGTHUNIT enum to match Rust declaration parity', async () => {
    const wrappedLater = new TextEncoder().encode(
      new TextDecoder().decode(twoProjects(true, false))
        .replace(
          '#201=IFCUNITASSIGNMENT((#10));',
          '#201=IFCUNITASSIGNMENT((#210));\n#210=IFCSIUNIT(*,IFCUNITENUM(.LENGTHUNIT.),$,.METRE.);',
        ),
    );
    const { meta, glb } = await generateLod1(wrappedLater);
    expect(meta.status).toBe('degraded');
    expect(meta.notes.join(' ')).toMatch(/length unit/i);
    expect(meta.failedElements).toEqual([203, 204]);
    expect(meta.fallback).toBeUndefined();
    checkWalls(parseGLBToMeshData(glb));

    await expect(generateLod1(wrappedLater, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
  });

  it('matches Rust inheritance for empty vs non-empty IFCDERIVEDUNIT length declarations on a later project', async () => {
    const withLaterUnit = (unitDecls: string) => new TextEncoder().encode(
      new TextDecoder().decode(twoProjects(true, false))
        .replace('#201=IFCUNITASSIGNMENT((#10));', `#201=IFCUNITASSIGNMENT((#210));\n${unitDecls}`),
    );
    const allIds = [...ids, 203, 204].sort((a, b) => a - b);

    // Empty element list: Rust omits the declaration (empty composed symbol) so project 2 inherits project 1.
    const emptyDerived = withLaterUnit('#210=IFCDERIVEDUNIT((),.LENGTHUNIT.,$);');
    const emptyNormal = await generateLod1(emptyDerived);
    expect(emptyNormal.meta.status).toBe('ok');
    expect(parseGLBToMeshData(emptyNormal.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(allIds);
    const emptyFallback = await generateLod1(emptyDerived, { __forceMeshingErrorForTest: true });
    expect(emptyFallback.meta.status).toBe('degraded');
    expect(emptyFallback.meta.fallback).toBe('boxes_from_lod0');
    expect(parseGLBToMeshData(emptyFallback.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(allIds);

    // Zero exponent element: composed symbol is also empty, so project 2 inherits project 1.
    const zeroExpDerived = withLaterUnit(
      '#210=IFCDERIVEDUNIT((#211),.LENGTHUNIT.,$);\n#211=IFCDERIVEDUNITELEMENT(#13,0);',
    );
    const zeroExpNormal = await generateLod1(zeroExpDerived);
    expect(zeroExpNormal.meta.status).toBe('ok');
    const zeroExpFallback = await generateLod1(zeroExpDerived, { __forceMeshingErrorForTest: true });
    expect(zeroExpFallback.meta.status).toBe('degraded');
    expect(zeroExpFallback.meta.fallback).toBe('boxes_from_lod0');

    // Non-empty derived length unit with a valid element: Rust declares LENGTHUNIT and refuses inheritance.
    const nonEmptyDerived = withLaterUnit(
      '#210=IFCDERIVEDUNIT((#211),.LENGTHUNIT.,$);\n#211=IFCDERIVEDUNITELEMENT(#13,1);',
    );
    const nonEmptyNormal = await generateLod1(nonEmptyDerived);
    expect(nonEmptyNormal.meta.status).toBe('degraded');
    expect(nonEmptyNormal.meta.notes.join(' ')).toMatch(/length unit/i);
    expect(nonEmptyNormal.meta.failedElements).toEqual([203, 204]);
    expect(nonEmptyNormal.meta.fallback).toBeUndefined();
    checkWalls(parseGLBToMeshData(nonEmptyNormal.glb));
    await expect(generateLod1(nonEmptyDerived, { __forceMeshingErrorForTest: true }))
      .rejects.toThrow(/length unit/i);
  });

  it('matches Rust 256-level typed scalar wrapper nesting boundary on conversion length units', async () => {
    const wrapScalar = (depth: number, value: string) =>
      `${'IFCLENGTHMEASURE('.repeat(depth)}${value}${')'.repeat(depth)}`;
    const withWrappedFactor = (depth: number) => new TextEncoder().encode(
      new TextDecoder().decode(fixture(walls, false))
        .replace('#2=IFCUNITASSIGNMENT((#13));', '#2=IFCUNITASSIGNMENT((#10));')
        .replace(
          "#10=IFCCONVERSIONBASEDUNITWITHOFFSET(#11,.LENGTHUNIT.,'YARD',#12,10.);",
          "#10=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'CUSTOM',#12);",
        )
        .replace(
          '#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.9144),#13);',
          `#12=IFCMEASUREWITHUNIT(${wrapScalar(depth, '0.3048')},#13);`,
        ),
    );

    for (const depth of [64, 255, 256]) {
      const model = withWrappedFactor(depth);
      const normal = await generateLod1(model);
      expect(normal.meta.status).toBe('ok');
      expect(parseGLBToMeshData(normal.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
      const fallback = await generateLod1(model, { __forceMeshingErrorForTest: true });
      expect(fallback.meta.status).toBe('degraded');
      expect(fallback.meta.fallback).toBe('boxes_from_lod0');
      expect(parseGLBToMeshData(fallback.glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids);
    }

    const tooDeep = withWrappedFactor(257);
    await expect(generateLod1(tooDeep)).rejects.toThrow(/length unit/i);
    await expect(generateLod1(tooDeep, { __forceMeshingErrorForTest: true }))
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

  it('does not report missing meshes when the refused project has no products', async () => {
    const { meta, glb } = await generateLod1(twoProjects(false));
    expect(meta.status).toBe('degraded');
    expect(meta.failedElements).toEqual([]);
    expect(meta.notes).toHaveLength(1);
    expect(meta.notes[0]).toMatch(/length unit/i);
    checkWalls(parseGLBToMeshData(glb));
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
