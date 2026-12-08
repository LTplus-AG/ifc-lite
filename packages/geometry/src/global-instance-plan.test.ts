/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { globalPlanColumns, globalPlanSkip, plannedJobs } from './global-instance-plan.js';

const columns = (extra: Record<string, unknown> = {}) => ({
  type: 'prepass-columns',
  mappedInstancePlan: new Uint32Array([7, 9]),
  mappedInstanceCounts: new Uint32Array([12, 3]),
  ...extra,
});

describe('global instance plan past the pre-pass job cap', () => {
  it('reads the skip reason from the prepass columns', () => {
    expect(globalPlanSkip(columns({ globalPlanSkipped: 'job-cap' }))).toBe('job-cap');
    expect(globalPlanSkip(columns())).toBeUndefined();
    expect(globalPlanSkip(columns({ globalPlanSkipped: 'memory-cap' }))).toBe('memory-cap'); // a reason a newer engine adds
    expect(globalPlanSkip(columns({ globalPlanSkipped: '' }))).toBeUndefined();
  });

  it('arms the workers when the plan applies and the pre-pass planned it', () => {
    expect(globalPlanColumns(columns(), true)).toEqual({ globalInstancing: true, mappedInstanceCounts: new Uint32Array([12, 3]) });
  });

  it('leaves the workers unarmed past the cap, exactly as with the plan off', () => {
    const capped = columns({ globalPlanSkipped: 'job-cap' });
    expect(globalPlanColumns(capped, true)).toEqual({});
    expect(globalPlanColumns(capped, true)).toEqual(globalPlanColumns(columns(), false));
  });

  it('forwards no key plan for jobs without a plan column', () => {
    expect(plannedJobs(new Uint32Array([1, 0, 10, 2, 10, 20]), undefined)).toBeNull();
  });
});
