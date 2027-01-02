/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15831: ViewCube delivers drag movement to a replaced onDrag callback before passive effects run. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, it } from 'node:test';
import { setLocale } from '@/i18n';
import { cleanup, mouseDown, renderCommits } from '@/test/render.js';
import { ViewCube } from './ViewCube.js';

interface DragHarnessProps {
  onDrag: (deltaX: number, deltaY: number) => void;
  moveTo?: { x: number; y: number };
}

function DragHarness({ onDrag, moveTo }: DragHarnessProps) {
  useLayoutEffect(() => {
    if (!moveTo) return;
    document.dispatchEvent(
      new window.MouseEvent('mousemove', { clientX: moveTo.x, clientY: moveTo.y, bubbles: true }),
    );
  }, [moveTo]);

  return <ViewCube onDrag={onDrag} />;
}

beforeEach(() => {
  setLocale('en');
});

afterEach(() => {
  cleanup();
});

it('#15831 routes active ViewCube drag movement to the newly committed onDrag callback before passive ref sync', () => {
  const previousCalls: Array<[number, number]> = [];
  const latestCalls: Array<[number, number]> = [];
  const previousOnDrag = (deltaX: number, deltaY: number) => {
    previousCalls.push([deltaX, deltaY]);
  };
  const latestOnDrag = (deltaX: number, deltaY: number) => {
    latestCalls.push([deltaX, deltaY]);
  };

  const view = renderCommits(<DragHarness onDrag={previousOnDrag} />, () => null);
  const faceButton = view.container.querySelector<HTMLElement>('[data-viewcube-zone="face"]');
  assert.ok(faceButton, 'ViewCube renders a draggable face control');

  // Press on the cube so ViewCube attaches its document-level mousemove listener.
  mouseDown(faceButton, { clientX: 10, clientY: 10 });

  // Replace onDrag and deliver document movement above the 5px drag threshold
  // from the parent layout effect, after commit and before passive effects run.
  view.rerender(<DragHarness onDrag={latestOnDrag} moveTo={{ x: 25, y: 18 }} />);

  assert.deepEqual(
    previousCalls,
    [],
    'the superseded onDrag callback must not receive movement after the new callback commits',
  );
  assert.deepEqual(
    latestCalls,
    [[30, 16]],
    'the newly committed onDrag callback receives the expected scaled drag delta once',
  );
});
