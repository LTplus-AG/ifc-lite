/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14895: a drawing whose stored shapes moved while they were read is cut again, a few times, and then ends in an error. */

import '../test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { act, useMemo } from 'react';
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

/** A panel whose cut is only good for the placement it was rendered with, as `useDrawingGeneration`'s is. */
async function placedPanel(t: { after: (run: () => unknown) => void }, onCut: (run: number, version: number) => void | 'held') {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let runs = 0, draw!: () => Promise<unknown>;
  const status: string[] = [], setDrawingStatus = (next: string) => { status.push(next); }, setDrawingError = () => {};
  function Panel({ version }: { version: number }): null {
    const computeDrawing = useMemo(() => async () => { setDrawingStatus('generating'); return onCut(++runs, version); }, [version]);
    draw = useDrawingRequests({ computeDrawing, drawing: null, setDrawingStatus, setDrawingError }).generateDrawing;
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  t.after(async () => { environment.IS_REACT_ACT_ENVIRONMENT = true; await act(async () => root.unmount()); });
  await act(async () => root.render(<Panel version={0} />));
  environment.IS_REACT_ACT_ENVIRONMENT = false; // act would hold the render of a move back
  return { draw: () => draw, runs: () => runs, status, render: (version: number) => root.render(<Panel version={version} />) };
}

it('one move whose render comes late costs one attempt (#15204)', async (t) => {
  let current = 0;
  const panel = await placedPanel(t, (run, version) => {
    if (run === 1) { current = 1; setTimeout(() => panel.render(1), 20); }
    if (version !== current) throw new ShapesMovedError();
  });
  await panel.draw()();
  assert.equal(panel.runs(), 2);
});

it('a request made with the function of an earlier render cuts with the newest inputs (#15204)', async (t) => {
  const versions: number[] = [];
  const panel = await placedPanel(t, (_run, version) => { versions.push(version); });
  const earlier = panel.draw();
  panel.render(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await earlier();
  assert.deepEqual(versions, [1]);
});

it('a cut that finds the geometry held after a move does not stay on "generating" (#15204)', async (t) => {
  const panel = await placedPanel(t, (run) => {
    if (run === 1) { setTimeout(() => panel.render(1), 0); throw new ShapesMovedError(); }
    return 'held';
  });
  await panel.draw()();
  assert.deepEqual([panel.runs(), panel.status.at(-1)], [2, 'idle']);
});
