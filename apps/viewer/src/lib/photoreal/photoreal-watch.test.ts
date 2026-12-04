/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SectionPlane } from '@ifc-lite/renderer';
import { PhotorealContentWatch, photorealBlocker, photorealContentKey } from './photoreal-watch';

const noShift = { x: 0, y: 0 };
const plane = (enabled: boolean): SectionPlane => ({ axis: 'down', position: 50, enabled } as SectionPlane);

describe('photorealContentKey', () => {
  it('is stable while geometry and visibility are unchanged', () => {
    const hidden = new Set([1, 2]);
    assert.equal(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7), photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7));
  });

  for (const field of ['hiddenIds', 'isolatedIds'] as const) {
    it(`invalidates a rendered image after an in-place ${field} swap (#12386)`, () => {
      const ids = new Set([1]);
      const frame = { [field]: ids };
      const watch = new PhotorealContentWatch();
      watch.update(frame, 7, () => true);
      const originalKey = watch.key;

      ids.delete(1);
      ids.add(2);

      assert.notEqual(photorealContentKey(frame, 7), originalKey);
      assert.equal(watch.update(frame, 7, () => true), false);
      assert.equal(photorealContentKey(frame, 7), watch.key);
    });
  }

  it('changes when geometry, the hidden set or the isolated set changes', () => {
    const hidden = new Set([1, 2]);
    const base = photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 8), base, 'a model loaded or unloaded');
    assert.notEqual(photorealContentKey({ hiddenIds: new Set([1, 2]), isolatedIds: null }, 7), base, 'the store replaced the set');
    hidden.add(3);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7), base, 'an id was added in place');
    hidden.delete(3);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: new Set([4]) }, 7), base, 'isolation started');
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: new Set() }, 7), base, 'an empty isolation hides everything');
  });
});

describe('photorealBlocker', () => {
  it('allows a plain view', () => {
    assert.equal(photorealBlocker({ sectionPlane: plane(false), extraSectionPlanes: [plane(false)] }, noShift), null);
  });

  it('refuses the terrain clip including a height of zero (#12386)', () => {
    assert.equal(photorealBlocker({ terrainClipY: 0 }, noShift), 'section');
  });

  it('refuses any active section plane or box, which the path tracer cannot cut yet', () => {
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }, noShift), 'section');
    assert.equal(photorealBlocker({ extraSectionPlanes: [plane(false), plane(true)] }, noShift), 'section');
    assert.equal(photorealBlocker({ clipBox: { min: [0, 0, 0], max: [1, 1, 1], enabled: true } }, noShift), 'section');
  });

  it('refuses a shifted lens (two-point perspective), which MuTracer cannot project', () => {
    assert.equal(photorealBlocker({}, { x: 0, y: 0.2 }), 'lens-shift');
  });
});

describe('photorealBlocker world context', () => {
  it('refuses the Cesium world context before anything else', () => {
    assert.equal(photorealBlocker({}, noShift, true), 'world');
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }, noShift, true), 'world');
    assert.equal(photorealBlocker({}, noShift, false), null);
  });
});
