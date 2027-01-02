/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The batches of a `diff --geometry` pass, each in the units of the project
 * that owns its elements (#14634).
 *
 * One batch call takes one length and one angle scale. A file whose projects
 * use different units carries `projectUnits` beside its job list, and each unit
 * class then goes to the engine in a call of its own. Any other file, and an
 * engine that predates the field, is cut as before. Restated here because the
 * command has no runtime dependency on `@ifc-lite/geometry`.
 */

/** Uint32 slots per job: `[id, start, end]`. */
const JOB_STRIDE = 3;

/** The pre-pass's optional `projectUnits`. */
export interface ProjectUnitColumns {
  /** Jobs that are not in the first project's units, class 0. */
  jobIds: Uint32Array;
  /** The class of each `jobIds` entry. */
  jobClasses: Uint32Array;
  /** Length unit to metres per class; NaN where the engine refuses the unit. */
  lengthScales: Float64Array;
  /** Plane angle to radians per class. */
  planeAngles: Float64Array;
}

/** What the batches are cut from. */
export interface BatchSource {
  jobs: Uint32Array;
  totalJobs: number;
  unitScale: number;
  planeAngleToRadians?: number;
  projectUnits?: ProjectUnitColumns;
}

/** The jobs of one batch call and the two scales it takes. */
export interface GeometryBatch {
  jobs: Uint32Array;
  unitScale: number;
  planeAngleToRadians?: number;
}

/** Every job once, at most `maxJobs` per batch: cut in job order, then by unit class. */
export function* geometryBatches(source: BatchSource, maxJobs: number): Generator<GeometryBatch> {
  const { projectUnits: units, unitScale, planeAngleToRadians } = source;
  const classOf = new Map<number, number>();
  units?.jobIds.forEach((id, i) => classOf.set(id, units.jobClasses[i]));

  for (let start = 0; start < source.totalJobs; start += maxJobs) {
    const end = Math.min(start + maxJobs, source.totalJobs);
    const jobs = source.jobs.slice(start * JOB_STRIDE, end * JOB_STRIDE);
    if (!units) {
      yield { jobs, unitScale, planeAngleToRadians };
      continue;
    }
    const byClass = new Map<number, number[]>();
    for (let at = 0; at < jobs.length; at += JOB_STRIDE) {
      const unitClass = classOf.get(jobs[at]) ?? 0;
      const kept = byClass.get(unitClass) ?? [];
      kept.push(jobs[at], jobs[at + 1], jobs[at + 2]);
      byClass.set(unitClass, kept);
    }
    for (const [unitClass, kept] of byClass) {
      yield {
        jobs: Uint32Array.from(kept),
        unitScale: units.lengthScales[unitClass],
        planeAngleToRadians: units.planeAngles[unitClass],
      };
    }
  }
}
