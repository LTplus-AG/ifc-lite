/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14895: a drawing whose stored shapes moved while they were read is cut again, a few times, and then ends in an error. */

import '../test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MOVED_ATTEMPTS, ShapesMovedError } from '@/lib/geometry-backing/shapes-moved';
import { useDrawingRequests } from './useDrawingRequests.js';

for (const [moves, cuts, message] of [[1, 2, null], [Infinity, MOVED_ATTEMPTS, 'The shapes were moved while they were read']] as const) {
  it(`shapes that move during ${moves} cuts`, async (t) => {
    let runs = 0, error: string | null = null, draw!: () => Promise<unknown>;
    const computeDrawing = async () => { if (runs++ < moves) throw new ShapesMovedError(); };
    const setDrawingError = (next: string | null) => { error = next; };
    function Panel(): null {
      draw = useDrawingRequests({ computeDrawing, drawing: null, setDrawingStatus: () => {}, setDrawingError }).generateDrawing;
      return null;
    }
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    t.after(() => act(async () => root.unmount()));
    await act(async () => root.render(<Panel />));
    await act(async () => { await draw().catch(() => {}); });
    assert.equal(runs, cuts);
    assert.equal(error, message);
  });
}
