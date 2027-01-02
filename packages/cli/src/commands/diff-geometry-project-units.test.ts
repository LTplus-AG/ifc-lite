/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `diff --geometry` meshes each element in its own project's units (#14634). */

import { describe, expect, it } from 'vitest';
import { runGeometryPass } from './diff-geometry.js';

interface Call { ids: number[]; unitScale: number; angle: number | undefined }

/** An engine that notes the jobs and scales of each batch call. */
function engine(prePass: Record<string, unknown>, fromSource: boolean) {
  const calls: Call[] = [];
  const batch = (jobs: Uint32Array, unitScale: number, ...rest: unknown[]) => {
    const ids = Array.from(jobs).filter((_, i) => i % 3 === 0);
    calls.push({ ids, unitScale, angle: rest[9] as number | undefined });
    return {
      geometryHashIds: Uint32Array.from(ids),
      geometryHashValues: BigUint64Array.from(ids, (id) => BigInt(id)),
      free: () => undefined,
    };
  };
  const api = {
    buildPrePassOnce: () => prePass,
    clearPrePassCache: () => undefined,
    ...(fromSource
      ? { setSourceBytes: () => undefined, processGeometryBatchFromSource: batch }
      : { processGeometryBatch: (_bytes: Uint8Array, jobs: Uint32Array, scale: number, ...rest: unknown[]) => batch(jobs, scale, ...rest) }),
  };
  return { api: api as unknown as Parameters<typeof runGeometryPass>[0], calls };
}

const jobs = (...ids: number[]) => Uint32Array.from(ids.flatMap((id) => [id, 0, 1]));

describe.each([['from the installed source', true], ['with the bytes', false]])('runGeometryPass %s', (_name, fromSource) => {
  it('sends each unit class in its own call with its own length and angle', () => {
    const { api, calls } = engine({
      totalJobs: 4, jobs: jobs(7, 8, 9, 10), unitScale: 0.001, planeAngleToRadians: 1,
      projectUnits: {
        jobIds: Uint32Array.of(8, 10), jobClasses: Uint32Array.of(1, 1),
        lengthScales: Float64Array.of(0.001, 1), planeAngles: Float64Array.of(1, 0.5),
      },
    }, fromSource);
    const { hashes, unitScale } = runGeometryPass(api, new Uint8Array(1));
    expect(calls).toEqual([
      { ids: [7, 9], unitScale: 0.001, angle: 1 },
      { ids: [8, 10], unitScale: 1, angle: 0.5 },
    ]);
    expect([...hashes.keys()].sort((a, b) => Number(a) - Number(b))).toEqual([7, 8, 9, 10]);
    expect(unitScale).toBe(0.001);
  });

  it('keeps one call per part for a file with one set of units', () => {
    const ids = Array.from({ length: 600 }, (_, i) => i + 1);
    const { api, calls } = engine({ totalJobs: 600, jobs: jobs(...ids), unitScale: 0.001, planeAngleToRadians: 0.5 }, fromSource);
    runGeometryPass(api, new Uint8Array(1));
    expect(calls.map((call) => [call.ids.length, call.unitScale, call.angle])).toEqual([[512, 0.001, 0.5], [88, 0.001, 0.5]]);
  });
});
