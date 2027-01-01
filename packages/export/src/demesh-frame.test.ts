/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16107: a simplified element of a model far from the origin was written where
 * the engine had moved it for meshing, up to thousands of kilometres from its
 * untouched neighbours. Real engine; the written STEP text is read by
 * `far-model.ts`, which shares no code with the writer.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { farModel, isReplaced, largestGap, stepVertices, wallId, type FarProject, type Point } from './__fixtures__/far-model.js';
import { DemeshSession, type DemeshSessionOptions } from './demesh-session.js';

const available = existsSync(fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url)));
if (!available) console.warn('demesh-frame tests need the engine: pnpm build:wasm');

/** f32 vertices about the element's own centre, so well below a tenth of a millimetre at any distance. */
const TOLERANCE_M = 1e-4;
const WALLS: Point[] = [[0, 0, 0], [10, 0, 0], [0, 10, 3]];
const A = wallId(0, 0);
const B = wallId(0, 1);

const ENGINE_SHIFT: FarProject[] = [{ site: [2_600_000, 1_200_000, 400], walls: WALLS }];
// Most walls are near the origin, so the engine shifts nothing; the 20 km spread makes the JS side do it.
const JS_SHIFT: FarProject[] = [{ site: [0, 0, 0], walls: [[20_000, 20, 30], [0, 20, 30], [10, 20, 30], [20, 20, 30], [30, 20, 30]] }];

describe.skipIf(!available)('#16107 DemeshSession far from the origin', () => {
  let gp: GeometryProcessor;
  beforeAll(async () => {
    gp = new GeometryProcessor({ enableInstancing: false });
    await gp.init();
  });
  afterAll(() => gp?.dispose());

  /** Simplify `ids`, check every wall against the source text, and return the frame the session worked in. */
  async function check(projects: FarProject[], ids: number[], options: DemeshSessionOptions = {}) {
    const source = farModel(projects);
    const session = new DemeshSession(source, { geometryProcessor: gp, ...options });
    const { renderMeshes, skipped } = await session.simplify(ids, 1);
    expect(skipped).toEqual([]);
    const { bytes } = await session.exportIfc();
    projects.forEach(({ unit = 1, walls }, p) => walls.forEach((_, w) => {
      const id = wallId(p, w);
      expect(isReplaced(bytes, id), `#${id} replaced`).toBe(ids.includes(id));
      expect(largestGap(stepVertices(bytes, id, unit), stepVertices(source, id, unit)), `#${id} moved (m)`).toBeLessThan(TOLERANCE_M);
    }));
    const originals = await session.originalMeshesFor(ids);
    for (const mesh of renderMeshes) {
      const original = originals.filter((m) => m.expressId === mesh.expressId);
      expect(largestGap(rendered([mesh]), rendered(original)), `render mesh #${mesh.expressId} (m)`).toBeLessThan(TOLERANCE_M);
    }
    return { shift: session.getOriginShift(), originals };
  }

  const rendered = (meshes: MeshData[]): Point[] => meshes.flatMap(({ positions: p, origin: o = [0, 0, 0] }) =>
    Array.from({ length: p.length / 3 }, (_, i): Point => [p[i * 3] + o[0], p[i * 3 + 1] + o[1], p[i * 3 + 2] + o[2]]));

  const load = async (projects: FarProject[]) => {
    const { meshes, coordinateInfo } = await gp.process(farModel(projects));
    return { meshes, coordinateInfo };
  };
  const moved = (meshes: MeshData[], by: Point): MeshData[] => meshes.map((m) => {
    const o = m.origin ?? [0, 0, 0];
    return { ...m, origin: [o[0] + by[0], o[1] + by[1], o[2] + by[2]] as Point };
  });

  it('keeps a model near the origin where it is', async () => {
    const { shift } = await check([{ site: [5, 7, 1], walls: WALLS }], [A]);
    expect(shift).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('writes elements the engine moved for meshing back to their place', async () => {
    const { shift, originals } = await check(ENGINE_SHIFT, [A]);
    expect(shift).toEqual({ x: 0, y: 0, z: 0 });
    expect(Math.max(...rendered(originals).flat().map(Math.abs))).toBeLessThan(1000);
  });

  it('writes elements the JS side moved back to their place', async () => {
    const { shift } = await check(JS_SHIFT, [A, B]);
    expect(shift.x).toBeGreaterThan(5000);
  });

  it('handles a turned and tilted site placement', async () => {
    await check([{ ...ENGINE_SHIFT[0], axes: [[0.1, -0.2, 1], [0.6, 0.8, 0]] }], [A]);
  });

  it('handles several projects with different length units', async () => {
    const site = ENGINE_SHIFT[0].site;
    await check([
      { site, walls: WALLS },
      { site: [site[0] + 50, site[1] + 20, site[2]], unit: 0.001, walls: WALLS },
    ], [A, wallId(1, 1)]);
  });

  it('takes supplied meshes with the coordinateInfo of their load', async () => {
    const engine = await load(ENGINE_SHIFT);
    expect(engine.coordinateInfo.wasmRtcOffset).toBeDefined();
    await check(ENGINE_SHIFT, [A], engine);
    await check(JS_SHIFT, [A, B], await load(JS_SHIFT));
  });

  it('adds both shifts when supplied meshes carry both', async () => {
    const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
    const originShift = { x: 30, y: 500, z: -70 };
    const both: CoordinateInfo = { ...coordinateInfo, originShift };
    const { shift } = await check(ENGINE_SHIFT, [A], { meshes: moved(meshes, [-30, -500, 70]), coordinateInfo: both });
    expect(shift).toEqual(originShift);
  });

  it('reads originShift alone in the Y-up axes it is documented in', async () => {
    const { meshes, coordinateInfo } = await load(JS_SHIFT);
    expect(coordinateInfo.wasmRtcOffset).toBeUndefined();
    await check(JS_SHIFT, [A, B], { meshes, originShift: coordinateInfo.originShift });
  });

  it('refuses meshes the engine moved when their coordinateInfo is missing', async () => {
    const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
    for (const options of [{ meshes }, { meshes, originShift: coordinateInfo.originShift }]) {
      await expect(new DemeshSession(farModel(ENGINE_SHIFT), { geometryProcessor: gp, ...options }).simplify([A], 1))
        .rejects.toThrow(/coordinateInfo is missing/);
    }
  });

  it('accepts meshes that were never moved without a coordinateInfo', async () => {
    const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
    await check(ENGINE_SHIFT, [A], { meshes: moved(meshes, worldYup({ coordinateInfo })) });
  });

  it.each<[string, FarProject]>([
    ['far geometry on a near placement', { site: [0, 0, 0], body: [3000, 500, 0], walls: WALLS }],
    ['far geometry beyond a far placement', { site: [4000, 0, 0], body: [3000, 500, 0], walls: WALLS }],
    ['geometry leading part of the way back', { site: [6000, 0, 0], body: [-2000, 0, 0], walls: WALLS }],
  ])('accepts unmoved meshes with %s', async (_name, project) => {
    const { meshes, coordinateInfo } = await load([project]);
    await check([project], [A], { meshes: moved(meshes, worldYup({ coordinateInfo })) });
  });

  it('checks nothing when coordinateInfo is given, even for geometry leading back to the origin', async () => {
    const project: FarProject = { site: [6000, 0, 0], body: [-6000, 0, 0], walls: WALLS };
    await check([project], [A], await load([project]));
  });

  it('refuses an originShift that contradicts coordinateInfo', async () => {
    const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
    const open = (originShift: { x: number; y: number; z: number }) =>
      new DemeshSession(farModel(ENGINE_SHIFT), { meshes, coordinateInfo, originShift });
    expect(() => open({ x: 1, y: 0, z: 0 })).toThrow(/originShift differs/);
    expect(() => open({ ...coordinateInfo.originShift })).not.toThrow();
  });
});

/** The engine's offset in the meshes' Y-up axes, spelled out so the test does not lean on the helper under test. */
function worldYup({ coordinateInfo }: { coordinateInfo: CoordinateInfo }): Point {
  const { x, y, z } = coordinateInfo.wasmRtcOffset ?? { x: 0, y: 0, z: 0 };
  return [x, z, -y];
}
