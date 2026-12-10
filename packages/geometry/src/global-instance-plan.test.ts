/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13138: past the pre-pass job cap the global instance plan must leave the workers exactly as with the plan off.
import { describe, expect, it } from 'vitest';
import { globalPlanColumns, plannedJobs } from './global-instance-plan.js';

const columns = (extra: Record<string, unknown> = {}) => ({
  type: 'prepass-columns',
  mappedInstancePlan: new Uint32Array([7, 9]),
  mappedInstanceCounts: new Uint32Array([12, 3]),
  ...extra,
});

describe('global instance plan past the pre-pass job cap (#13138)', () => {
  it('arms the workers when the plan applies and the pre-pass planned it', () => {
    expect(globalPlanColumns(columns(), true)).toEqual({ globalInstancing: true, mappedInstanceCounts: new Uint32Array([12, 3]) });
  });

  it('leaves the workers unarmed past the cap, exactly as with the plan off', () => {
    const capped = columns({ globalPlanSkipped: 'job-cap' });
    expect(globalPlanColumns(capped, true)).toEqual({});
    expect(globalPlanColumns(capped, true)).toEqual(globalPlanColumns(columns(), false));
  });

  it('leaves the workers unarmed for a skip reason a newer engine adds, and arms for an empty one', () => {
    expect(globalPlanColumns(columns({ globalPlanSkipped: 'memory-cap' }), true)).toEqual({});
    expect(globalPlanColumns(columns({ globalPlanSkipped: '' }), true)).toEqual(globalPlanColumns(columns(), true));
  });

  it('forwards no key plan for jobs without a plan column', () => {
    expect(plannedJobs(new Uint32Array([1, 0, 10, 2, 10, 20]), undefined)).toBeNull();
  });
});
