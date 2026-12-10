/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { sectionCapHighlight } from './cap-highlight.js';

it('uses the active theme’s selection and hover colours for section caps (#12042)', () => {
  const selection = {
    light: [0x2e / 255, 0x7d / 255, 0xe9 / 255, 1],
    dark: [0x7a / 255, 0xa2 / 255, 0xf7 / 255, 1],
  };
  const hover = [0x9e / 255, 0xcc / 255, 1, 1];

  for (const theme of ['light', 'dark'] as const) {
    const map = sectionCapHighlight({
      theme,
      activeTool: 'section',
      hoverHighlightEnabled: true,
      hoverState: { entityId: 9 },
    }, 5, undefined);
    assert.ok(map);
    assert.deepEqual(map.get('*:5'), selection[theme], `${theme} selection`);
    assert.deepEqual(map.get('*:9'), hover, `${theme} hover`);
  }
});
