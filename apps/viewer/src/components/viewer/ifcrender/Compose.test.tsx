/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import '@/i18n/catalogues/render-panel.register';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { cleanup, render } from '@/test/render';
import { initialBrief, type Source } from '@/lib/ifcrender/brief';
import { Compose } from './Compose';

afterEach(cleanup);

it('explains a failed visibility check without hiding a usable frame (#13352)', () => {
  const image = new Blob(['frame'], { type: 'image/png' });
  const source: Source = {
    frame: { blob: image, width: 100, height: 100, aspectRatio: '1:1' },
    shot: {
      id: 'shot', image, width: 100, height: 100, materialPickFailed: true,
      materials: [], light: 'daylight', trace: false, models: ['A'], revision: '1',
      camera: {
        key: 'camera', p: { x: 1, y: 1, z: 1 }, t: { x: 0, y: 0, z: 0 }, u: { x: 0, y: 1, z: 0 },
        fovDeg: 55, orthographic: false, orthoSize: 1, aspect: 1, shiftX: 0, shiftY: 0,
      },
    },
  };
  const ui = render(<Compose source={source} brief={initialBrief()} refining={false}
    options={{ trace: false, selection: false, framing: 'current' }}
    capture={() => {}} reference={() => {}} patch={() => {}} />);
  assert.match(ui.querySelector('output')?.textContent ?? '', /continue without material suggestions/);
  assert.ok(ui.querySelector('img[alt="Captured view"]'));
});
