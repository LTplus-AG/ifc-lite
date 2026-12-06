/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  sunDirectionForTimeOfDay,
  formatHourOfDay,
  SUN_DAY_START,
  SUN_DAY_END,
} from './sun-time-of-day.js';

function isUnit(v: [number, number, number]): boolean {
  const len = Math.hypot(v[0], v[1], v[2]);
  return Math.abs(len - 1) < 1e-6;
}

describe('sunDirectionForTimeOfDay', () => {
  it('returns a unit vector at every hour', () => {
    for (let h = 0; h <= 24; h += 0.5) {
      assert.ok(isUnit(sunDirectionForTimeOfDay(h).sunDirection), `not unit at ${h}h`);
    }
  });

  it('rises in the east (+X) and sets in the west (−X)', () => {
    const dawn = sunDirectionForTimeOfDay(SUN_DAY_START);
    const dusk = sunDirectionForTimeOfDay(SUN_DAY_END);
    assert.ok(dawn.sunDirection[0] > 0.5, `dawn not eastward: ${dawn.sunDirection[0]}`);
    assert.ok(dusk.sunDirection[0] < -0.5, `dusk not westward: ${dusk.sunDirection[0]}`);
  });

  it('peaks at noon (highest altitude, sun nearly overhead)', () => {
    const noon = sunDirectionForTimeOfDay((SUN_DAY_START + SUN_DAY_END) / 2);
    const morning = sunDirectionForTimeOfDay(9);
    assert.ok(noon.altitudeDeg > morning.altitudeDeg, 'noon should be higher than morning');
    assert.ok(noon.sunDirection[1] > 0.85, `noon sun not high enough: y=${noon.sunDirection[1]}`);
  });

  it('stands in the south (+Z) at noon, as the georeferenced study maps north to −Z', () => {
    const noon = sunDirectionForTimeOfDay(12);
    const morning = sunDirectionForTimeOfDay(9);
    const afternoon = sunDirectionForTimeOfDay(15);
    assert.ok(noon.sunDirection[2] > 0.3, `noon sun not southward: z=${noon.sunDirection[2]}`);
    assert.ok(morning.sunDirection[2] > 0 && afternoon.sunDirection[2] > 0, 'the arc stays south of the east-west line');
  });

  it('keeps the sun above the horizon (finite shadows) at the day edges', () => {
    assert.ok(sunDirectionForTimeOfDay(SUN_DAY_START).altitudeDeg >= 6, 'dawn altitude floored');
    assert.ok(sunDirectionForTimeOfDay(SUN_DAY_END).altitudeDeg >= 6, 'dusk altitude floored');
    assert.ok(sunDirectionForTimeOfDay(SUN_DAY_START).sunDirection[1] > 0, 'dawn sun below horizon');
  });

  it('clamps out-of-range and non-finite input to the day window', () => {
    assert.deepEqual(sunDirectionForTimeOfDay(3).sunDirection, sunDirectionForTimeOfDay(SUN_DAY_START).sunDirection);
    assert.deepEqual(sunDirectionForTimeOfDay(22).sunDirection, sunDirectionForTimeOfDay(SUN_DAY_END).sunDirection);
    assert.ok(isUnit(sunDirectionForTimeOfDay(NaN).sunDirection));
  });
});

describe('formatHourOfDay', () => {
  it('formats fractional hours as HH:MM', () => {
    assert.equal(formatHourOfDay(6), '06:00');
    assert.equal(formatHourOfDay(13.5), '13:30');
    assert.equal(formatHourOfDay(9.25), '09:15');
  });

  it('rolls a minute that rounds up to 60 into the next hour', () => {
    assert.equal(formatHourOfDay(12.999), '13:00');
    assert.equal(formatHourOfDay(8.9999), '09:00');
  });

  it('handles non-finite and out-of-range input without NaN', () => {
    assert.equal(formatHourOfDay(NaN), '00:00');
    assert.equal(formatHourOfDay(Infinity), '00:00');
    assert.equal(formatHourOfDay(-5), '00:00');
    assert.equal(formatHourOfDay(100), '23:59');
  });
});
