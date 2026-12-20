/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vegetation layer's runs, directly: whether a ring is closed cannot be seen
 * through the layer when the box breaks it, since the segments at the break are
 * dropped anyway. Kept apart so vegetation.test.ts imports only entry points.
 */

import { describe, expect, it } from 'vitest';
import { densifyNear } from '../src/vegetation-layer.js';

describe('vegetation runs', () => {
  it('marks only an unbroken ring as closed: one the box breaks is rejoined as an open run (#13364)', () => {
    const bbox = { minX: 0, minY: 0, maxX: 30, maxY: 30 };
    const runs = (line: number[][]) => densifyNear(line, bbox, 0.5, { steps: 1e6, capped: false, limit: 1e6 });
    const inside = [[5, 5], [15, 5], [15, 15], [5, 15], [5, 5]];
    expect(runs(inside).map((r) => r.closed)).toEqual([true]);
    // Closed to within rounding noise, as lines() treats it.
    expect(runs([...inside.slice(0, 4), [5 + 1e-9, 5]]).map((r) => r.closed)).toEqual([true]);
    const broken = runs([[20, 20], [40, 20], [40, 40], [20, 40], [20, 20]]);
    expect(broken.map((r) => r.closed)).toEqual([false]);
    // The rejoined run passes through the start corner instead of starting there.
    expect(broken[0].pts[0]).not.toEqual([20, 20]);
    expect(broken[0].pts.some(([x, y]) => x === 20 && y === 20)).toBe(true);
  });
});
