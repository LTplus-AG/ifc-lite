/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `getThemeClearColor` decodes `VIEWPORT_CANVAS_HEX` into the renderer's
 * RGBA clear colour. The contrast suites only check that the result reads
 * well against overlay ink, which a swapped channel order or a dropped alpha
 * on these near-neutral greys would still pass, so pin the decode itself.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWPORT_CANVAS_HEX, getThemeClearColor } from './viewportTheme.js';

function expected(r: number, g: number, b: number): [number, number, number, number] {
  return [r / 255, g / 255, b / 255, 1];
}

describe('getThemeClearColor — viewport canvas clear colour', () => {
  it('decodes the light canvas hex as opaque sRGB in R, G, B order', () => {
    assert.equal(VIEWPORT_CANVAS_HEX.light, '#e7e7e5');
    assert.deepEqual(getThemeClearColor('light'), expected(0xe7, 0xe7, 0xe5));
  });

  it('decodes the dark canvas hex as opaque sRGB in R, G, B order', () => {
    assert.equal(VIEWPORT_CANVAS_HEX.dark, '#232322');
    assert.deepEqual(getThemeClearColor('dark'), expected(0x23, 0x23, 0x22));
  });

  it('returns a fresh tuple per call, so a caller mutating its copy cannot repaint the other', () => {
    const a = getThemeClearColor('light');
    a[0] = 0;
    assert.deepEqual(getThemeClearColor('light'), expected(0xe7, 0xe7, 0xe5));
  });
});
