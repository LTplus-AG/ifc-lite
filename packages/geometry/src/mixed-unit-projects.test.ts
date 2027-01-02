/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IfcAPI } from '@ifc-lite/wasm';
import { MIXED_UNIT_CASES, WALL_SIZE_M, mixedUnitModel, type MixedUnitModel } from '../../../tests/e2e/mixed-unit-projects.fixture.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { convertMeshCollectionToBatch } from './geometry-coordinate.js';
import { splitJobsByProjectUnits } from './project-unit-batches.js';
import { resolveRtcFrame } from './rtc-frame.js';
import type { MeshData } from './types.js';

// Real wasm, never a mock: the offset under test is chosen inside the engine.
// Skips when the runtime is not built (`bash scripts/build-wasm.sh`).
const WASM = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const built = existsSync(WASM);

/** To the micrometre: scaling millimetres may leave a rounding error in the last digit. */
const rounded = (values: Iterable<number>) => Array.from(values, (value) => Math.round(value * 1e6) / 1e6);

/** The low and high corner of a mesh in the renderer's Y-up frame. */
function box({ positions, origin = [0, 0, 0] }: MeshData): { low: number[]; high: number[] } {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3, value = positions[i]! + origin[axis]!;
    low[axis] = Math.min(low[axis]!, value);
    high[axis] = Math.max(high[axis]!, value);
  }
  return { low, high };
}

describe.skipIf(!built)('projects in different units over the real wasm boundary (#14634)', () => {
  let api: IfcAPI | undefined;
  beforeAll(async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(WASM) });
    api = new wasm.IfcAPI();
  });
  afterAll(() => api?.free());

  /** The offset of the last `meta` the streaming pre-pass sends before its first job, which is the one the workers mesh in. */
  function streamedOffset(engine: IfcAPI, bytes: Uint8Array): number[] {
    let offset: number[] = [];
    let jobsSeen = false;
    engine.buildPrePassStreaming(bytes, (event: { type: string; rtcOffset?: Float64Array }) => {
      jobsSeen ||= event.type === 'jobs';
      if (event.type === 'meta' && !jobsSeen) offset = Array.from(event.rtcOffset ?? []);
    }, 1024, undefined, false);
    engine.clearPrePassCache();
    expect(jobsSeen).toBe(true);
    return offset;
  }

  function check(model: MixedUnitModel): void {
    if (!api) throw new Error('wasm engine not initialised');
    const { offset, walls, axes, text } = model;
    const bytes = new TextEncoder().encode(text);
    expect(rounded(streamedOffset(api, bytes)), 'streaming pre-pass').toEqual([offset.x, offset.y, offset.z]);

    const pre = api.buildPrePassOnce(bytes);
    const frame = resolveRtcFrame(pre);
    expect(rounded([frame.x, frame.y, frame.z]), 'one-shot pre-pass').toEqual([offset.x, offset.y, offset.z]);
    expect(frame.needsShift).toBe(true);

    // The mesh path of a small file: one batch per project unit, then the bounds the camera fits.
    const coordinates = new CoordinateHandler();
    coordinates.setWasmMetadata(pre.unitScale, { x: frame.x, y: frame.y, z: frame.z }, frame, pre.siteOrigin);
    const meshes = new Map<number, MeshData>();
    for (const batch of splitJobsByProjectUnits(pre.jobs, pre.unitScale, pre.planeAngleToRadians, pre.projectUnits)) {
      const converted = convertMeshCollectionToBatch(api.processGeometryBatch(
        bytes, batch.jobs, batch.unitScale, frame.x, frame.y, frame.z, frame.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors, batch.planeAngleToRadians,
        pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
      ));
      coordinates.processMeshesIncremental(converted);
      for (const mesh of converted) meshes.set(mesh.expressId, mesh);
    }
    expect([...meshes.keys()].sort((a, b) => a - b)).toEqual(walls.map((wall) => wall.id));

    const info = coordinates.getFinalCoordinateInfo();
    expect(info.originShift, 'the engine already moved the model').toEqual({ x: 0, y: 0, z: 0 });
    expect(info.boundsRecoveryFallbackCount ?? 0, 'no mesh is left out of the bounds').toBe(0);
    const { min, max } = info.shiftedBounds;
    expect(max.y - min.y, 'bounds height').toBeCloseTo(WALL_SIZE_M.up, 3);
    for (const [low, high] of [[min.x, max.x], [min.z, max.z]] as const) {
      expect(high - low).toBeGreaterThanOrEqual(1);
      expect(Math.max(Math.abs(low), Math.abs(high)), 'within 1 km of the frame origin').toBeLessThan(1000);
    }

    // Every wall where the file puts it: Y-up, so east is x and north is -z.
    for (const wall of walls) {
      const { low, high } = box(meshes.get(wall.id)!);
      const [east, north] = [wall.east - offset.x, wall.north - offset.y];
      const expected = [east - 1, 0, -north - 0.5, east + 1, WALL_SIZE_M.up, -north + 0.5];
      [...low, ...high].forEach((value, i) => expect(Math.abs(value - expected[i]!), `wall #${wall.id}, value ${i}`).toBeLessThan(1e-3));
    }

    // Every grid axis starts at the centre of its project's first wall and is 7 m long.
    const own = api.parseGridLines(text);
    expect(Array.from(api.parseGridLinesInFrame(text, frame)), 'the overlay picks the frame of the meshes').toEqual(Array.from(own));
    expect(own).toHaveLength(axes.length * 6);
    axes.forEach(({ from }, i) => {
      const { low, high } = box(meshes.get(from.id)!);
      const start = own.subarray(i * 6, i * 6 + 3), end = own.subarray(i * 6 + 3, i * 6 + 6);
      const centre = [(low[0]! + high[0]!) / 2, low[1]!, (low[2]! + high[2]!) / 2];
      centre.forEach((value, axis) => expect(Math.abs(start[axis]! - value), `axis ${i} at its wall, ${axis}`).toBeLessThan(1e-3));
      expect(Math.abs(end[0]! - start[0]! - 7), `axis ${i} length`).toBeLessThan(1e-3);
    });
  }

  for (const place of MIXED_UNIT_CASES) {
    for (const counts of [[1, 2], [20, 60]] as const) {
      it(`${place.first} first at ${place.distance}, ${counts.join(' + ')} walls: walls and grid lines are in one local frame`, () => {
        check(mixedUnitModel(place, counts));
      });
    }
    it(`${place.first} first at ${place.distance}: a second project recorded after its 60 walls is still read in its own units`, () => {
      check(mixedUnitModel(place, [20, 60], { lateProject: true }));
    });
  }
});
