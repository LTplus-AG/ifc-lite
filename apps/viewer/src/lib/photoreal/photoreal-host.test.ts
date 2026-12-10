/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import {
  exportPhotorealStill, exportPhotorealVideo, photorealActive, photorealAvailable, registerPhotorealHost, startPhotoreal, stopPhotoreal,
  subscribePhotoreal, togglePhotoreal,
} from './photoreal-host';

describe('Render mode toggle state (#12386)', () => {
  it('is off and unavailable until a viewer renderer registers', async () => {
    assert.equal(photorealAvailable(), false);
    assert.equal(photorealActive(), false);
    await assert.rejects(togglePhotoreal(), /no viewer renderer registered/);
    assert.equal(photorealActive(), false);
  });

  it('refuses a still size no device takes before starting Render mode (#12437)', async () => {
    // Starting would reject with "no viewer renderer registered"; the size is refused first.
    await assert.rejects(exportPhotorealStill({ width: 800.5, height: 600 }, false), { name: 'PhotorealExportSizeError', problem: 'tooSmall' });
    await assert.rejects(exportPhotorealVideo({ width: 800.5, height: 600 }, [], { fps: 30 }), { name: 'PhotorealExportSizeError', problem: 'tooSmall' }, 'a video too (#12438)');
    assert.equal(photorealActive(), false);
  });

  it('rejects a video without camera frames before starting Render (#12438)', async () => {
    await assert.rejects(exportPhotorealVideo({ width: 800, height: 600 }, [], { fps: 30 }), /needs a camera per frame/);
    assert.equal(photorealActive(), false);
  });

  it('notifies subscribers on stop and stops notifying after unsubscribe', () => {
    let calls = 0;
    const unsubscribe = subscribePhotoreal(() => { calls++; });
    stopPhotoreal();
    assert.equal(calls, 1);
    unsubscribe();
    stopPhotoreal();
    assert.equal(calls, 1);
  });

  it('turns off at once when stopped while still loading, and a new start is not swallowed', async () => {
    const unregister = registerPhotorealHost({} as Renderer, () => ({}) as RenderOptions);
    const global = globalThis as { __ifcLitePhotoreal?: unknown };
    assert.equal(typeof global.__ifcLitePhotoreal, 'object');
    const first = startPhotoreal();
    assert.equal(photorealActive(), true);
    stopPhotoreal();
    assert.equal(photorealActive(), false, 'the button must flip off immediately');
    const second = startPhotoreal();
    assert.equal(second === first, false, 'a re-enable must start a fresh attempt');
    assert.equal(photorealActive(), true);
    stopPhotoreal();
    // Both attempts were cancelled before a session existed: they settle quietly.
    await Promise.all([first, second]);
    assert.equal(photorealActive(), false);
    unregister();
    assert.equal(photorealAvailable(), false);
    assert.equal('__ifcLitePhotoreal' in globalThis, false, 'unregister removes the automation handle');
  });

  it('settles quietly when stopped while the session is still starting, but reports a real failure', async () => {
    const stopsMidStart = { getCanvas() { stopPhotoreal(); throw new Error('aborted mid-collect'); } } as unknown as Renderer;
    let unregister = registerPhotorealHost(stopsMidStart, () => ({}) as RenderOptions);
    await startPhotoreal(); // must resolve: the user turned it off, no error toast
    assert.equal(photorealActive(), false);
    unregister();

    const broken = { getCanvas() { throw new Error('no canvas'); } } as unknown as Renderer;
    unregister = registerPhotorealHost(broken, () => ({}) as RenderOptions);
    await assert.rejects(startPhotoreal(), /no canvas/);
    assert.equal(photorealActive(), false);
    unregister();
  });
});
