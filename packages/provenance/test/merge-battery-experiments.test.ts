/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DEFAULT_MERGE_SEMANTICS, runDerivedCutSensitivity, runSpatialAblation } from '../src/index.js';

describe('merge battery experiment witnesses (#13375)', () => {
  it('reaches the pinned containment rejection when the spatial rule is ablated', async () => {
    // Schedule 258 is the first containment rejection pinned by the full grid.
    // A prefix exercises the same seeded stream without rerunning all 1,000 schedules.
    const ablation = await runSpatialAblation({ schedules: 259, seed: 20260724, verifyEvery: 0 });
    expect(ablation.unsoundScheduleIndices).toContain(258);
    expect(ablation.unsoundApplyFailed).toBe(1);
    expect(ablation.unsoundCaughtBySpatialRule).toBe(ablation.unsoundAutoMerges);
  }, 60_000);

  it('holds generation fixed in the matched grid and varies it in the regenerated grid', async () => {
    const report = await runDerivedCutSensitivity({ schedules: 1, seed: 20260724 });
    const matched = report.matched.derivedNoContainment;
    const regenerated = report.regenerated.derivedNoContainment;
    expect(matched.semantics).toEqual({ cuts: 'derived', containment: 'off' });
    expect(matched.generatorSemantics).toEqual(DEFAULT_MERGE_SEMANTICS);
    expect(regenerated.semantics).toEqual(matched.semantics);
    expect(regenerated.generatorSemantics).toEqual(regenerated.semantics);
  });
});
