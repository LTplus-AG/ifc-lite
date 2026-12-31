/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-project unit columns emitted by pre-pass when a multi-project file mixes
 * length or plane-angle units (#14634). Matches the wire contract consumed by
 * CLI `diff --geometry`, standalone HTML viewer, and landing measure.
 */
export interface ProjectUnitColumns {
  /** Jobs that are not in the first project's units (class 0). */
  jobIds: Uint32Array;
  /** Unit-class index (`1..lengthScales.length - 1`) for each `jobIds` entry. */
  jobClasses: Uint32Array;
  /** Length unit → metres per class; `NaN` where the engine refuses the unit. */
  lengthScales: Float64Array;
  /** Plane angle → radians per class. */
  planeAngles: Float64Array;
}

export interface ProjectUnitLookup {
  classOf: ReadonlyMap<number, number>;
  lengthScales: Float64Array;
  planeAngles: Float64Array;
}

export interface ProjectUnitBatch {
  jobs: Uint32Array;
  unitScale: number;
  planeAngleToRadians?: number;
}

const JOB_STRIDE = 3;

/** Build a reusable per-job unit-class lookup once per session or pre-pass. */
export function buildProjectUnitLookup(
  projectUnits: ProjectUnitColumns | undefined,
): ProjectUnitLookup | undefined {
  if (!projectUnits) return undefined;
  const classOf = new Map<number, number>();
  for (let i = 0; i < projectUnits.jobIds.length; i++) {
    classOf.set(projectUnits.jobIds[i]!, projectUnits.jobClasses[i]!);
  }
  return {
    classOf,
    lengthScales: projectUnits.lengthScales,
    planeAngles: projectUnits.planeAngles,
  };
}

/** Whether any unit class in `projectUnits` has a refused (non-finite or non-positive) length scale. */
export function hasRefusedProjectUnitClass(
  projectUnits: ProjectUnitColumns | ProjectUnitLookup | undefined,
): boolean {
  if (!projectUnits) return false;
  for (let i = 0; i < projectUnits.lengthScales.length; i++) {
    const scale = projectUnits.lengthScales[i];
    if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return true;
  }
  return false;
}

/**
 * Split a flat `[id, start, end, ...]` job slice by unit class.
 * Fast path: when `projectUnits` is absent, returns the slice unchanged.
 * Classes whose `lengthScale` is not finite (`NaN`, refused unit) are skipped.
 */
export function splitJobsByProjectUnits(
  jobs: Uint32Array,
  unitScale: number,
  planeAngleToRadians: number | undefined,
  projectUnits: ProjectUnitColumns | ProjectUnitLookup | undefined,
): ProjectUnitBatch[] {
  if (!projectUnits || jobs.length === 0) {
    return jobs.length === 0 ? [] : [{ jobs, unitScale, planeAngleToRadians }];
  }
  const classOf = 'classOf' in projectUnits
    ? projectUnits.classOf
    : buildProjectUnitLookup(projectUnits)!.classOf;
  const byClass = new Map<number, number[]>();
  for (let at = 0; at + 2 < jobs.length; at += JOB_STRIDE) {
    const unitClass = classOf.get(jobs[at]!) ?? 0;
    const scale = projectUnits.lengthScales[unitClass];
    if (scale === undefined || !Number.isFinite(scale) || scale <= 0) continue;
    let bucket = byClass.get(unitClass);
    if (!bucket) {
      bucket = [];
      byClass.set(unitClass, bucket);
    }
    bucket.push(jobs[at]!, jobs[at + 1]!, jobs[at + 2]!);
  }
  const out: ProjectUnitBatch[] = [];
  for (const [unitClass, kept] of byClass) {
    out.push({
      jobs: Uint32Array.from(kept),
      unitScale: projectUnits.lengthScales[unitClass]!,
      planeAngleToRadians: projectUnits.planeAngles[unitClass],
    });
  }
  return out;
}
