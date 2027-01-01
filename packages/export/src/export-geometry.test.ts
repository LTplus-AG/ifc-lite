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
function workerDelivery() {
  const original = GeometryProcessor.prototype.processAdaptive;
  vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (
    this: GeometryProcessor, bytes, options,
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!this.meshingSettings().enableInstancing) {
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

  it('accepts empty shards but refuses packed parts from a shared processor', async () => {
    const gp = new GeometryProcessor({ enableInstancing: true });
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

    workerDelivery();
    const packed = new GeometryProcessor({ enableInstancing: true });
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

  it('explains why a refused file cannot be simplified', async () => {
    const session = new DemeshSession(fixture(walls, true));
    try {
      await expect(session.heaviest(8)).rejects.toThrow(/length unit/i);
    } finally {
      session.destroy();
    }
  });

  it('keeps valid projects and reports the missing ID on partial unit refusal', async () => {
    const original = GeometryProcessor.prototype.processAdaptive;
    vi.spyOn(GeometryProcessor.prototype, 'processAdaptive').mockImplementation(async function* (
      this: GeometryProcessor, bytes, options,
    ): AsyncGenerator<StreamingGeometryEvent> {
      yield { type: 'unitRefused' };
      for await (const e of original.call(this, bytes, options)) {
        yield e.type === 'batch' ? { ...e, meshes: e.meshes.filter(m => m.expressId !== ids[0]) } : e;
      }
    });
    const { meta, glb } = await generateLod1(fixture());
    expect(meta.status).toBe('degraded');
    expect(meta.notes.join(' ')).toMatch(/length unit/i);
    expect(meta.failedElements).toEqual([ids[0]]);
    expect(meta.fallback).toBeUndefined();
    expect(parseGLBToMeshData(glb).map(m => m.expressId).sort((a, b) => a - b)).toEqual(ids.slice(1));
  });
});
