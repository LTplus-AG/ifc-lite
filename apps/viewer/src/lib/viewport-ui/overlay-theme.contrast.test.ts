/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { contrastRatio } from '@/test/contrast/wcag';
import { getThemeClearColor } from '@/utils/viewportUtils';
import { OVERLAY_PALETTES, tokenToRgba } from './overlay-theme';

it('keeps the selection and hover highlight tokens at 3:1 against the canvas (#12042)', () => {
  for (const theme of ['light', 'dark'] as const) {
    const [r, g, b] = getThemeClearColor(theme);
    const canvas = { r: r * 255, g: g * 255, b: b * 255, a: 1 };
    for (const token of ['highlight-primary', 'highlight-secondary'] as const) {
      const hex = OVERLAY_PALETTES[theme][token];
      assert.ok(hex, `${theme} ${token} is defined`);
      const [r, g, b, a] = tokenToRgba(hex);
      const ratio = contrastRatio({ r: r * 255, g: g * 255, b: b * 255, a }, canvas);
      assert.ok(ratio >= 3, `${theme} ${token}: ${ratio.toFixed(2)}:1 against the canvas`);
    }
  }
});
