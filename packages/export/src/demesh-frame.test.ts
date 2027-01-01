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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  /** Open a session on `meshes` and simplify; rejects or writes the right place. */
  const simplify = (projects: FarProject[], options: DemeshSessionOptions, ids = [A]) =>
    new DemeshSession(farModel(projects), { geometryProcessor: gp, ...options }).simplify(ids, 1);
  const REFUSED = /Pass coordinateInfo from the same result/;
  const zero = { x: 0, y: 0, z: 0 };

  it.each<[string, FarProject[]]>([
    ['far placements', ENGINE_SHIFT],
    ['walls 1.1, 2.5 and 7 km out', [{ site: [0, 0, 0], walls: [[1100, 0, 0], [2500, 0, 0], [7000, 0, 0]] }]],
  ])('refuses supplied meshes without the engine offset: %s', async (_name, projects) => {
    const { meshes, coordinateInfo } = await load(projects);
    expect(coordinateInfo.wasmRtcOffset).toBeDefined();
    await expect(simplify(projects, { meshes })).rejects.toThrow(REFUSED);
    await expect(simplify(projects, { meshes, originShift: zero })).rejects.toThrow(REFUSED);
    await expect(simplify(projects, { meshes, coordinateInfo: { originShift: zero } })).rejects.toThrow(REFUSED);
    await check(projects, [A], { meshes, coordinateInfo });
  });

  it.each<[string, Omit<FarProject, 'site'>]>([
    ['spread to one side', { walls: JS_SHIFT[0].walls }],
    ['spread to the other side', { walls: [[-20_000, 0, 0], [0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]] }],
    // The engine does not look at the position of an extrusion, so it leaves this one to the JS side.
    ['with map coordinates in its geometry only', { body: [2_600_000, 1_200_000, 400], walls: WALLS }],
  ])('refuses a model the JS side moves without a frame, also for a selection of its meshes: %s', async (_name, model) => {
    const projects: FarProject[] = [{ site: [0, 0, 0], ...model }];
    const { meshes, coordinateInfo } = await load(projects);
    expect(coordinateInfo.wasmRtcOffset).toBeUndefined();
    await expect(simplify(projects, { meshes })).rejects.toThrow(REFUSED);
    await expect(simplify(projects, { meshes: meshes.filter((m) => m.expressId === B) }, [B])).rejects.toThrow(REFUSED);
    await check(projects, [A, B], { meshes, coordinateInfo });
  });

  it.each<[string, FarProject]>([
    ['near the origin', { site: [5, 7, 1], walls: WALLS }],
    // 1,273 m away, but no coordinate beyond 1 km, which is what the engine tests.
    ['spread 7 km each way', { site: [0, 0, 0], walls: [[-7000, 0, 0], [0, 0, 0], [10, 0, 0], [20, 0, 0], [7000, 0, 0]] }],
    ['with walls 8 km out in two directions', { site: [0, 0, 0], walls: [[8000, 0, 0], [0, 8000, 0], [0, 0, 0], [10, 0, 0], [20, 0, 0]] }],
    ['whose geometry leads back to the origin', { site: [900, 900, 0], body: [-700, -700, 0], walls: WALLS }],
  ])('accepts meshes without a frame for a model no load moves: %s', async (_name, project) => {
    const { meshes, coordinateInfo } = await load([project]);
    expect([coordinateInfo.wasmRtcOffset, coordinateInfo.originShift]).toEqual([undefined, zero]);
    await check([project], [A], { meshes });
    await check([project], [A], { meshes, originShift: zero });
  });

  it('compares with the file although some supplied meshes were changed, and with the processor of its own', async () => {
    const near: FarProject[] = [{ site: [5, 7, 1], walls: WALLS }];
    const { meshes } = await load(near);
    const changed = meshes.map((m) => (m.expressId === B ? { ...m, positions: m.positions.map((v) => v * 0.9) } : m));
    await check(near, [A], { meshes: changed });
    await check(near, [A, B], { meshes, geometryProcessor: undefined });
  });

  describe('the option coordinateInfo', () => {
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

    it('takes any stated engine offset, such as one shared by a federation or zero for unmoved meshes', async () => {
      const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
      const own = coordinateInfo.wasmRtcOffset!;
      await check(ENGINE_SHIFT, [A], {
        meshes: moved(meshes, [50, 2, -70]), coordinateInfo: { originShift: zero, wasmRtcOffset: { x: own.x - 50, y: own.y - 70, z: own.z - 2 } },
      });
      const unmoved = moved(meshes, worldYup({ coordinateInfo }));
      for (const coordinateInfo of [{ originShift: zero, wasmRtcOffset: zero }, { wasmRtcOffset: zero }, {}, undefined]) {
        await check(ENGINE_SHIFT, [A], { meshes: unmoved, coordinateInfo });
      }
    });

    it('checks a coordinateInfo that leaves something out against the file', async () => {
      const projects: FarProject[] = [{ site: [0, 0, 0], walls: [[-20_000, 20, 30], [0, 20, 30], [10, 20, 30], [20, 20, 30], [30, 20, 30]] }];
      const { meshes, coordinateInfo } = await load(projects);
      expect(coordinateInfo.originShift.x).toBeLessThan(-5000);
      for (const partial of [{}, { originShift: zero }, { wasmRtcOffset: zero }, { originShift: null, wasmRtcOffset: null }]) {
        await expect(simplify(projects, { meshes, coordinateInfo: partial }), JSON.stringify(partial)).rejects.toThrow(REFUSED);
      }
      await check(projects, [A, B], { meshes, coordinateInfo: { originShift: coordinateInfo.originShift } });
      await check(projects, [A, B], { meshes, coordinateInfo });
    });

    it('takes the coordinateInfo of a streamed load, whose JS shift is its own', async () => {
      const meshes: MeshData[] = [];
      let coordinateInfo: CoordinateInfo | undefined;
      for await (const event of gp.processStreaming(farModel(JS_SHIFT))) {
        if (event.type === 'batch') meshes.push(...event.meshes);
        if (event.type === 'complete') coordinateInfo = event.coordinateInfo;
      }
      await check(JS_SHIFT, [A, B], { meshes, coordinateInfo });
    });

    it('refuses an originShift that contradicts coordinateInfo by more than a micrometre', async () => {
      const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
      await expect(simplify(ENGINE_SHIFT, { meshes, coordinateInfo, originShift: { x: 1, y: 0, z: 0 } })).rejects.toThrow(/originShift differs/);
      await check(ENGINE_SHIFT, [A], { meshes, coordinateInfo, originShift: { x: 5e-7, y: 0, z: 0 } });
      const js = await load(JS_SHIFT);
      await expect(simplify(JS_SHIFT, { ...js, originShift: zero })).rejects.toThrow(/originShift differs/);
    });
  });

  it.each<[string, (from: { coordinateInfo: CoordinateInfo }) => DemeshSessionOptions]>([
    ['no frame', () => ({})],
    ['part of the frame', ({ coordinateInfo }) => ({ coordinateInfo: { originShift: coordinateInfo.originShift } })],
  ])('leaves one moved element of three out and names it: %s', async (_name, stated) => {
    const near: FarProject[] = [{ site: [5, 7, 1], walls: WALLS }];
    const { meshes, coordinateInfo } = await load(near);
    const one = meshes.flatMap((m) => (m.expressId === B ? moved([m], [94, 0, 0]) : [m]));
    const source = farModel(near);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = new DemeshSession(source, { geometryProcessor: gp, meshes: one, ...stated({ coordinateInfo }) });
    expect((await session.simplify([A, B], 1)).skipped).toEqual([{ expressId: B, reason: 'invalid-geometry' }]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`not where the file.*#${B}$`)));
    warn.mockRestore();
    const { bytes, report } = await session.exportIfc();
    expect(report.replaced).toEqual([A]);
    for (const id of [A, B]) expect(largestGap(stepVertices(bytes, id), stepVertices(source, id))).toBeLessThan(TOLERANCE_M);
  });

  describe('originShift alone', () => {
    // Y = 0 and Z = -1.4992 m leave a JS shift of 0.8 mm, so both readings are within a millimetre of the file.
    const CLOSE: FarProject[] = [{ site: [0, 0, 0], walls: [-20_000, 0, 10, 20, 30].map((x): Point => [x, 0, -1.4992]) }];

    it('takes the reading that fits better when both are within a millimetre', async () => {
      const { meshes, coordinateInfo } = await load(CLOSE);
      const { x, y, z } = coordinateInfo.originShift;
      expect([Math.abs(y) > 5e-4, Math.abs(y) < 1e-3]).toEqual([true, true]);
      const source = farModel(CLOSE);
      for (const originShift of [{ x, y: 0 - z, z: y }, { x, y, z }]) {
        const session = new DemeshSession(source, { geometryProcessor: gp, meshes, originShift });
        await session.simplify([A], 1);
        expect(largestGap(stepVertices((await session.exportIfc()).bytes, A), stepVertices(source, A))).toBeLessThan(TOLERANCE_M);
      }
    });

    it('refuses when the meshes lie halfway between both readings', async () => {
      const projects: FarProject[] = [{ site: [0, 0, 0], walls: WALLS }];
      const meshes = moved((await load(projects)).meshes, [-300, -0.0004, 0]);
      await expect(simplify(projects, { meshes, originShift: { x: 300, y: 0, z: 0.0008 } })).rejects.toThrow(/about as well in Y-up as in Z-up/);
    });

    it('accepts a shift along x, which reads the same in both axis systems', async () => {
      const projects: FarProject[] = [{ site: [0, 0, 0], walls: WALLS }];
      const { meshes } = await load(projects);
      await check(projects, [A], { meshes: moved(meshes, [-300, 0, 0]), originShift: { x: 300, y: 0, z: 0 } });
    });

    it('accepts the engine offset itself, the way around the old fault', async () => {
      const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
      await check(ENGINE_SHIFT, [A], { meshes, originShift: coordinateInfo.wasmRtcOffset });
    });

    it('accepts the JS shift in the axes the same load proves, documented or turned by the caller', async () => {
      const { meshes, coordinateInfo } = await load(JS_SHIFT);
      const { x, y, z } = coordinateInfo.originShift;
      expect(Math.min(Math.abs(y), Math.abs(z))).toBeGreaterThan(1);
      await check(JS_SHIFT, [A, B], { meshes, originShift: { x, y, z } });
      await check(JS_SHIFT, [A, B], { meshes, originShift: { x, y: -z, z: y } });
    });

    it('takes a Z-up shift that happens to have the numbers of the JS shift for what it is', async () => {
      const { meshes, coordinateInfo } = await load(JS_SHIFT);
      const { x, y, z } = coordinateInfo.originShift;
      // Put the meshes back where the file has them, then move them by (x, y, z) in Z-up axes.
      const own = moved(moved(meshes, [x, y, z]), [-x, -z, y]);
      await check(JS_SHIFT, [A, B], { meshes: own, originShift: { x, y, z } });
    });

    it('accepts a shift of the caller\'s own in either axis system', async () => {
      const projects: FarProject[] = [{ site: [0, 0, 0], walls: WALLS }];
      const meshes = moved((await load(projects)).meshes, [-300, -40, -70]);
      await check(projects, [A], { meshes, originShift: { x: 300, y: 40, z: 70 } });
      await check(projects, [A], { meshes, originShift: { x: 300, y: -70, z: 40 } });
    });

    it('refuses everything else', async () => {
      const js = await load(JS_SHIFT);
      const { x, y, z } = js.coordinateInfo.originShift;
      await expect(simplify(JS_SHIFT, { meshes: js.meshes, originShift: { x, y: y + 1, z } })).rejects.toThrow(REFUSED);
      const engine = await load(ENGINE_SHIFT);
      const own = engine.coordinateInfo.wasmRtcOffset!;
      await expect(simplify(ENGINE_SHIFT, { meshes: engine.meshes, originShift: { ...own, x: own.x + 1 } })).rejects.toThrow(REFUSED);
    });

    it('refuses the engine offset when the same load adds a JS shift to it', async () => {
      const projects: FarProject[] = [{ site: ENGINE_SHIFT[0].site, walls: [...WALLS, [0, 20, 0], [0, 30, 0], [30_000, 0, 0]] }];
      const { meshes, coordinateInfo } = await load(projects);
      expect(coordinateInfo.originShift.x).toBeGreaterThan(5000);
      await expect(simplify(projects, { meshes, originShift: coordinateInfo.wasmRtcOffset })).rejects.toThrow(REFUSED);
      await check(projects, [A, B], { meshes, coordinateInfo });
    });
  });

  it('checks nothing while nothing is simplified, and checks once for calls at the same time', async () => {
    const { meshes, coordinateInfo } = await load(ENGINE_SHIFT);
    expect(await simplify(ENGINE_SHIFT, { meshes }, [])).toMatchObject({ elements: [], skipped: [] });
    expect((await simplify(ENGINE_SHIFT, { meshes }, [999_999])).skipped).toHaveLength(1);
    const near: FarProject[] = [{ site: [5, 7, 1], walls: WALLS }];
    const session = new DemeshSession(farModel(near), { geometryProcessor: gp, meshes: (await load(near)).meshes });
    const both = await Promise.all([session.simplify([A], 1), session.simplify([B], 1)]);
    expect(both.map((r) => r.elements.length)).toEqual([1, 1]);
    expect(coordinateInfo.wasmRtcOffset).toBeDefined();
  });
});

/** The engine's offset in the meshes' Y-up axes, spelled out so the test does not lean on the helper under test. */
function worldYup({ coordinateInfo }: { coordinateInfo: CoordinateInfo }): Point {
  const { x, y, z } = coordinateInfo.wasmRtcOffset ?? { x: 0, y: 0, z: 0 };
  return [x, z, -y];
}
