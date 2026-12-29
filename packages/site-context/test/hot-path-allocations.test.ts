/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hot-path allocation and copy guards for terrain meshing, building mesh
 * normalization, and site-context GLB encode/decode, reached through the
 * package's public entry point only.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveCrs } from '@ifc-lite/geo';
import {
  buildSiteContext,
  decodeSiteContextGlb,
  encodeSiteContextGlb,
  SiteContextFormatError,
  type SiteContextDocument,
} from '../src/index.js';
import { paraboloid, stubGeodata } from './stub-geodata.js';
import { prismFeature, stubReader, type BoxSpec } from './tiles-support.js';
import { expectSameDocument } from './same-document.js';

const CENTRE = { x: 2_600_000, y: 1_200_000 };

function polygonRing(cx: number, cy: number, radius: number, sides: number): Array<[number, number]> {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < sides; i++) {
    const angle = (2 * Math.PI * i) / sides;
    ring.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  return ring;
}

function withDuplicateInteriorAndDegenerate(spec: BoxSpec, featureId: number) {
  const base = prismFeature(spec, featureId);
  const wallGroup = base.groups[0];
  const roofGroup = base.groups[1];
  const wallSlice = base.indices.subarray(wallGroup.start, wallGroup.start + wallGroup.count);
  const roofSlice = base.indices.subarray(roofGroup.start, roofGroup.start + roofGroup.count);
  const wallsWithExtras = new Uint32Array(wallSlice.length + 9);
  wallsWithExtras.set(wallSlice, 0);
  // Duplicate of first wall face (same part -> counted as repeated face).
  wallsWithExtras[wallSlice.length] = wallSlice[0];
  wallsWithExtras[wallSlice.length + 1] = wallSlice[1];
  wallsWithExtras[wallSlice.length + 2] = wallSlice[2];
  // Interface copy of first roof face inside wall part (both parts -> counted as interior).
  wallsWithExtras[wallSlice.length + 3] = roofSlice[0];
  wallsWithExtras[wallSlice.length + 4] = roofSlice[1];
  wallsWithExtras[wallSlice.length + 5] = roofSlice[2];
  // Zero-area degenerate triangle (counted as degenerate).
  wallsWithExtras[wallSlice.length + 6] = wallSlice[0];
  wallsWithExtras[wallSlice.length + 7] = wallSlice[0];
  wallsWithExtras[wallSlice.length + 8] = wallSlice[1];

  const indices = new Uint32Array(wallsWithExtras.length + roofSlice.length);
  indices.set(wallsWithExtras, 0);
  indices.set(roofSlice, wallsWithExtras.length);
  return {
    ...base,
    indices,
    groups: [
      { ...wallGroup, start: 0, count: wallsWithExtras.length },
      { ...roofGroup, start: wallsWithExtras.length, count: roofSlice.length },
    ],
  };
}

describe('site-context hot-path allocations and copies', () => {
  beforeAll(async () => {
    await resolveCrs({ epsg: 2056 });
    // Warm the cached LV95 transformer in buildings-convert before spying on sorts.
    await buildSiteContext({
      centre: CENTRE,
      radius: 40,
      layers: ['buildings'],
      geodata: stubGeodata(),
      buildings: {
        reader: stubReader([
          prismFeature({ ring: polygonRing(CENTRE.x, CENTRE.y, 8, 4), base: 500, top: 510 }, 0),
        ]),
      },
    });
  }, 30_000);

  it('builds terrain chunks and skirt without per-cell Uint32Array.set or Float32Array.from copies', async () => {
    const hole = (x: number, y: number) => x > CENTRE.x + 10 && x < CENTRE.x + 20 && y > CENTRE.y + 10 && y < CENTRE.y + 20;
    const u32Set = vi.spyOn(Uint32Array.prototype, 'set');
    const f32From = vi.spyOn(Float32Array, 'from');
    let doc: SiteContextDocument;
    let u32SetCalls: number;
    let f32FromCalls: number;
    try {
      doc = await buildSiteContext({
        centre: CENTRE,
        radius: 70,
        layers: ['terrain'],
        geodata: stubGeodata({ height: paraboloid, noData: hole }),
      });
      u32SetCalls = u32Set.mock.calls.length;
      f32FromCalls = f32From.mock.calls.length;
    } finally {
      u32Set.mockRestore();
      f32From.mockRestore();
    }

    expect(u32SetCalls).toBe(0);
    expect(f32FromCalls).toBe(0);

    const layer = doc.layers[0];
    const chunks = layer.features.filter((f) => f.attributes.part === 'surface');
    const skirt = layer.features.find((f) => f.attributes.part === 'skirt');
    expect(chunks.length).toBe(9);
    expect(skirt).toBeDefined();
    const dropped = layer.issues.find((i) => i.code === 'terrain-nodata-cells')?.count ?? 0;
    expect(dropped).toBe(20 * 20);
    const surfaceTris = chunks.reduce((sum, f) => sum + f.mesh!.indices.length / 3, 0);
    expect(surfaceTris).toBe(2 * (280 * 280 - dropped));
    // Verify adjacent chunk seams keep identical coordinates and normals bit for bit.
    const seen = new Map<string, string>();
    let shared = 0;
    for (const chunk of chunks) {
      const p = chunk.mesh!.positions;
      const n = chunk.mesh!.normals;
      for (let i = 0; i < p.length; i += 3) {
        const key = `${chunk.origin[0] + p[i]},${chunk.origin[1] + p[i + 1]}`;
        const val = `${chunk.origin[2] + p[i + 2]}|${n[i]},${n[i + 1]},${n[i + 2]}`;
        const prev = seen.get(key);
        if (prev !== undefined) {
          shared++;
          expect(val).toBe(prev);
        } else {
          seen.set(key, val);
        }
      }
    }
    expect(shared).toBeGreaterThan(0);
  });

  it('normalizes building meshes without per-triangle Array.prototype.sort calls while keeping dedup and winding exact', async () => {
    const dodecagon: BoxSpec = {
      ring: polygonRing(CENTRE.x - 20, CENTRE.y, 12, 12),
      base: 500,
      top: 514,
      attributes: { EGID: 1001, UUID: 'DODEC', DACH_MAX: 514, DACH_MIN: 514, GELAENDEPUNKT: 500, GESAMTHOEHE: 14 },
    };
    const lShape: BoxSpec = {
      ring: [
        [CENTRE.x + 15, CENTRE.y],
        [CENTRE.x + 45, CENTRE.y],
        [CENTRE.x + 45, CENTRE.y + 10],
        [CENTRE.x + 25, CENTRE.y + 10],
        [CENTRE.x + 25, CENTRE.y + 30],
        [CENTRE.x + 15, CENTRE.y + 30],
      ],
      base: 501,
      top: 509,
      attributes: { EGID: 1002, UUID: 'LSHAPE', DACH_MAX: 509, DACH_MIN: 509, GELAENDEPUNKT: 501, GESAMTHOEHE: 8 },
    };
    const features = [
      withDuplicateInteriorAndDegenerate(dodecagon, 0),
      prismFeature(lShape, 1),
    ];

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    let doc: SiteContextDocument;
    let sortCalls: number;
    try {
      doc = await buildSiteContext({
        centre: CENTRE,
        radius: 100,
        layers: ['buildings'],
        geodata: stubGeodata(),
        buildings: { reader: stubReader(features) },
      });
      sortCalls = sortSpy.mock.calls.length;
    } finally {
      sortSpy.mockRestore();
    }

    // Only the two base-footprint convex hulls and candidate distance sort may call Array.prototype.sort.
    expect(sortCalls).toBeLessThanOrEqual(3);

    const layer = doc.layers[0];
    expect(layer.features).toHaveLength(2);
    expect(layer.issues.find((i) => i.code === 'buildings-degenerate-triangles')?.count).toBe(1);
    expect(layer.issues.find((i) => i.code === 'buildings-repeated-faces')?.count).toBe(1);
    expect(layer.issues.find((i) => i.code === 'buildings-interior-faces')?.count).toBe(2);

    for (const feature of layer.features) {
      const mesh = feature.mesh!;
      expect(mesh.parts?.map((p) => p.name)).toEqual(['roof', 'wall']);
      const roofPart = mesh.parts![0];
      // Every emitted roof triangle must point upward (+z).
      for (let idx = roofPart.firstIndex; idx < roofPart.firstIndex + roofPart.indexCount; idx += 3) {
        const nz = mesh.normals[idx * 3 + 2];
        expect(nz).toBeGreaterThan(0.99);
      }
      // Every emitted normal must be unit length.
      for (let i = 0; i < mesh.normals.length; i += 3) {
        expect(Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2])).toBeCloseTo(1, 5);
      }
    }
  });

  it('encodes GLB with one payload copy and decodes without TypedArray iterator allocations', async () => {
    const doc = await buildSiteContext({
      centre: { x: CENTRE.x + 0.25, y: CENTRE.y - 0.25 },
      radius: 70,
      layers: ['terrain', 'parcel', 'buildings'],
      geodata: stubGeodata({ height: paraboloid, noData: (x, y) => x > CENTRE.x + 50 && y > CENTRE.y + 50 }),
      subject: { egid: '42' },
      buildings: {
        reader: stubReader([
          prismFeature({ ring: polygonRing(CENTRE.x, CENTRE.y, 10, 6), base: 595, top: 607, attributes: { EGID: 42, DACH_MAX: 607 } }, 0),
          prismFeature({ ring: polygonRing(CENTRE.x + 30, CENTRE.y + 20, 8, 5), base: 597, top: 604 }, 1),
        ]),
      },
    });

    const u8Set = vi.spyOn(Uint8Array.prototype, 'set');
    let glb: Uint8Array;
    let copiedBytes = 0;
    try {
      glb = encodeSiteContextGlb(doc);
      for (const [src] of u8Set.mock.calls) copiedBytes += src.length;
    } finally {
      u8Set.mockRestore();
    }

    // Single pass into the final GLB buffer: total bytes copied via Uint8Array.set stays below total GLB size.
    expect(copiedBytes).toBeGreaterThan(0);
    expect(copiedBytes).toBeLessThan(glb.byteLength);

    const origF32Iter = Float32Array.prototype[Symbol.iterator];
    const origU32Iter = Uint32Array.prototype[Symbol.iterator];
    let f32IterCalls = 0;
    let u32IterCalls = 0;
    Float32Array.prototype[Symbol.iterator] = function (this: Float32Array) {
      f32IterCalls++;
      return origF32Iter.call(this);
    };
    Uint32Array.prototype[Symbol.iterator] = function (this: Uint32Array) {
      u32IterCalls++;
      return origU32Iter.call(this);
    };
    let decoded: SiteContextDocument;
    try {
      decoded = decodeSiteContextGlb(glb);
    } finally {
      Float32Array.prototype[Symbol.iterator] = origF32Iter;
      Uint32Array.prototype[Symbol.iterator] = origU32Iter;
    }

    expect(f32IterCalls).toBe(0);
    expect(u32IterCalls).toBe(0);
    expectSameDocument(decoded, doc);

    // Corrupt a float inside the BIN chunk to NaN and confirm indexed validation still refuses it.
    const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const jsonLen = dv.getUint32(12, true);
    const corrupted = glb.slice();
    new DataView(corrupted.buffer).setFloat32(28 + jsonLen, Number.NaN, true);
    expect(() => decodeSiteContextGlb(corrupted)).toThrow(SiteContextFormatError);
  });
});
