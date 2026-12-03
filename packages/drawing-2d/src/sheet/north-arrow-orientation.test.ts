/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DEFAULT_NORTH_ARROW } from './scale-bar-types.js';
import { northArrowRotationFromTrueNorth, resolveNorthArrow } from './north-arrow-orientation.js';

describe('northArrowRotationFromTrueNorth (clockwise degrees from sheet-up = project +Y)', () => {
  it('TrueNorth (0, 1) is 0 degrees clockwise', () => {
    expect(northArrowRotationFromTrueNorth({ x: 0, y: 1 })).toBe(0);
  });
  it('TrueNorth (0.766044, 0.642788) is 50 degrees clockwise (AC20-FZK-Haus, #12571)', () => {
    expect(northArrowRotationFromTrueNorth({ x: 0.766044, y: 0.642788 })).toBeCloseTo(50, 2);
  });
  it('TrueNorth (1, 0) is 90 degrees clockwise: north points right', () => {
    expect(northArrowRotationFromTrueNorth({ x: 1, y: 0 })).toBe(90);
  });
  it('TrueNorth (-1, 0) is -90, that is 90 degrees counter-clockwise: north points left', () => {
    expect(northArrowRotationFromTrueNorth({ x: -1, y: 0 })).toBe(-90);
  });
  it('TrueNorth (0, -1) is 180: north points down', () => {
    expect(northArrowRotationFromTrueNorth({ x: 0, y: -1 })).toBe(180);
  });
  it('an absent, zero or non-finite TrueNorth is 0', () => {
    expect([undefined, null, { x: 0, y: 0 }, { x: NaN, y: 1 }].map((v) => northArrowRotationFromTrueNorth(v))).toEqual([0, 0, 0, 0]);
  });
});

describe('resolveNorthArrow', () => {
  const north = { x: 0.766044, y: 0.642788 };
  it('a plan follows TrueNorth', () => {
    expect(resolveNorthArrow({ ...DEFAULT_NORTH_ARROW }, { isPlan: true, trueNorth: north }).rotation).toBeCloseTo(50, 2);
  });
  it('a section or elevation keeps the stored arrow', () => {
    expect(resolveNorthArrow({ ...DEFAULT_NORTH_ARROW }, { isPlan: false, trueNorth: north }).rotation).toBe(0);
  });
  it('a rotation the user set wins, even 0 once marked manual', () => {
    expect(resolveNorthArrow({ ...DEFAULT_NORTH_ARROW, rotation: 12 }, { isPlan: true, trueNorth: north }).rotation).toBe(12);
    expect(resolveNorthArrow({ ...DEFAULT_NORTH_ARROW, rotation: 0, rotationManual: true }, { isPlan: true, trueNorth: north }).rotation).toBe(0);
  });
  it('a model without TrueNorth stays at 0', () => {
    expect(resolveNorthArrow({ ...DEFAULT_NORTH_ARROW }, { isPlan: true, trueNorth: undefined }).rotation).toBe(0);
  });
});
