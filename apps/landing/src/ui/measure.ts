/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAPI } from '@ifc-lite/wasm';

export interface Measured {
  name: string;
  bytes: number;
  /** Milliseconds to find the entities, and to make the triangles. */
  read: number;
  mesh: number;
  entities: number;
  triangles: number;
  elements: number;
}

/** What this uses of the engine. */
export interface Engine {
  scanEntitiesFastBytes(bytes: Uint8Array): unknown[];
  buildPrePassOnce(bytes: Uint8Array): ReturnType<IfcAPI['buildPrePassOnce']>;
  processGeometryBatch(...args: Parameters<IfcAPI['processGeometryBatch']>): {
    readonly length: number;
    takeMesh(index: number): { readonly expressId: number; readonly indices: Uint32Array; free(): void } | undefined;
    free(): void;
  };
  clearPrePassCache(): void;
}

/** Building elements the engine makes in one go, and numbers it wants for each. Between two parts it can say that it goes on. */
const PART = 500;
const JOB = 3;

/** What a file whose projects use different units says beside its jobs: which are not in the first project's units, and the units of each class. */
interface ProjectUnits {
  jobIds: Uint32Array;
  jobClasses: Uint32Array;
  lengthScales: Float64Array;
  planeAngles: Float64Array;
}

interface Batch { jobs: Uint32Array; length: number; angle: number | undefined }

/** The batches of one part. The engine takes one length and one angle unit at a time, so each unit class gets its own (#14634). */
function batches(jobs: Uint32Array, length: number, angle: number | undefined, units: ProjectUnits | undefined): Batch[] {
  if (!units) return [{ jobs, length, angle }];
  const classOf = new Map(Array.from(units.jobIds, (id, i) => [id, units.jobClasses[i]] as const));
  const byClass = new Map<number, number[]>();
  for (let at = 0; at < jobs.length; at += JOB) {
    const unitClass = classOf.get(jobs[at]) ?? 0;
    const kept = byClass.get(unitClass) ?? [];
    kept.push(...jobs.subarray(at, at + JOB));
    byClass.set(unitClass, kept);
  }
  return Array.from(byClass, ([unitClass, kept]) => (
    { jobs: Uint32Array.from(kept), length: units.lengthScales[unitClass], angle: units.planeAngles[unitClass] }
  ));
}

/** Reads a file and makes its triangles, `onPart` after each part of the work. Whatever happens, the engine gets its memory back. */
export function measure(api: Engine, bytes: Uint8Array, name: string, onPart: () => void = () => {}): Measured {
  const start = performance.now();
  const entities = api.scanEntitiesFastBytes(bytes).length;
  const scanned = performance.now();
  onPart();
  let triangles = 0;
  const elements = new Set<number>();
  try {
    const pre = api.buildPrePassOnce(bytes);
    const [x, y, z] = pre.rtcOffset ?? [0, 0, 0];
    const jobs: Uint32Array = pre.jobs;
    onPart();
    for (let from = 0; from < jobs.length; from += PART * JOB) {
      for (const batch of batches(jobs.subarray(from, from + PART * JOB), pre.unitScale, pre.planeAngleToRadians, pre.projectUnits)) {
        const meshes = api.processGeometryBatch(
          bytes, batch.jobs, batch.length, x, y, z, pre.needsShift,
          pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors, batch.angle,
        );
        try {
          for (let i = 0; i < meshes.length; i += 1) {
            const mesh = meshes.takeMesh(i);
            if (!mesh) continue;
            try {
              triangles += mesh.indices.length / 3;
              elements.add(mesh.expressId);
            } finally {
              mesh.free();
            }
          }
        } finally {
          meshes.free();
        }
      }
      onPart();
    }
  } finally {
    api.clearPrePassCache();
  }
  return { name, bytes: bytes.length, read: scanned - start, mesh: performance.now() - scanned, entities, triangles, elements: elements.size };
}
