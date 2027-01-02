/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ByteStreamingPrePassResult, UnitRefusedEvent } from './byte-streaming-prepass-result.js';
import { buildProjectUnitLookup, hasRefusedProjectUnitClass, type ProjectUnitColumns } from './project-unit-batches.js';

const usable = (scale: number) => Number.isFinite(scale) && scale > 0;

/** Count only scheduled jobs. The class columns also include unscheduled type
 * candidates and omit class zero. A class can cover several IfcProjects. */
export function unitRefusal(refused: boolean | undefined, units?: ProjectUnitColumns) {
  if (!refused && !hasRefusedProjectUnitClass(units)) return;
  const total = !units || !units.lengthScales.some(usable);
  const wholeFileEvent: UnitRefusedEvent | undefined = total ? { type: 'unitRefused' } : undefined;
  const lookup = total ? undefined : buildProjectUnitLookup(units);
  const sample: number[] = [];
  let count = 0;
  return {
    wholeFileEvent,
    add(jobs: Uint32Array): UnitRefusedEvent | undefined {
      const first = count === 0;
      if (!lookup) {
        count += jobs.length / 3;
        return first && count ? wholeFileEvent : undefined;
      }
      for (let i = 0; i < jobs.length; i += 3) {
        const id = jobs[i]!;
        if (usable(lookup.lengthScales[lookup.classOf.get(id) ?? 0]!)) continue;
        count++;
        if (sample.length < 10) sample.push(id);
      }
      return first && count ? { type: 'unitRefused', partial: true } : undefined;
    },
    report() {
      if (!count) return;
      const advice = ' Check the project length unit and its conversion to metres.';
      if (total) {
        console.warn('Unusable IFC length unit. No geometry from this file can be drawn.' + advice);
        return;
      }
      const ids = sample.map(id => '#' + id).join(', ');
      const detail = ' (' + ids + (count > sample.length ? ', …' : '') + ')';
      console.warn('Unusable IFC length unit. Skipped geometry processing for ' + count + ' product' + (count === 1 ? '' : 's') + detail + '.' + advice);
    },
  };
}

export function reportUnitRefusal(prePass: ByteStreamingPrePassResult) {
  const refusal = unitRefusal(prePass.unitRefused, prePass.projectUnits);
  if (!refusal) return;
  if (!prePass.totalJobs || !prePass.jobs) return refusal.wholeFileEvent;
  const event = refusal.add(prePass.jobs);
  refusal.report();
  return event;
}
