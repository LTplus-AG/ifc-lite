/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ByteStreamingPrePassResult } from './byte-streaming-prepass-result.js';
import { buildProjectUnitLookup, hasRefusedProjectUnitClass, type ProjectUnitColumns } from './project-unit-batches.js';

const usable = (scale: number) => Number.isFinite(scale) && scale > 0;

/** Count only scheduled jobs. The class columns also include unscheduled type
 * candidates and omit class zero. A class can cover several IfcProjects. */
export function unitRefusal(refused: boolean | undefined, units?: ProjectUnitColumns) {
  if (!refused && !hasRefusedProjectUnitClass(units)) return;
  const total = !units || !units.lengthScales.some(usable);
  const lookup = total ? undefined : buildProjectUnitLookup(units);
  const sample: number[] = [];
  let count = 0;
  return {
    add(jobs: Uint32Array) {
      if (!lookup) return;
      for (let i = 0; i < jobs.length; i += 3) {
        const id = jobs[i]!;
        if (usable(lookup.lengthScales[lookup.classOf.get(id) ?? 0]!)) continue;
        count++;
        if (sample.length < 10) sample.push(id);
      }
    },
    report(stream: boolean) {
      if (total) {
        const message = 'IFC length unit has no usable conversion to metres. No geometry can be produced.';
        if (!stream) throw new Error(message);
        console.error(message);
        return;
      }
      const ids = sample.map(id => '#' + id).join(', ');
      const detail = ids ? ' (' + ids + (count > sample.length ? ', …' : '') + ')' : '';
      console.warn('Unusable IFC length unit. Skipped ' + count + ' product' + (count === 1 ? '' : 's') + detail + '.');
    },
  };
}

export function reportUnitRefusal(prePass: ByteStreamingPrePassResult, stream: boolean): boolean {
  const refusal = unitRefusal(prePass.unitRefused, prePass.projectUnits);
  if (!refusal) return false;
  if (prePass.jobs) refusal.add(prePass.jobs);
  refusal.report(stream);
  return true;
}
