/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The clash tour's "See it in context" step completes when the on-select focus
 * mode changes from the one it started on. A start mode outside the known list
 * must not be read as Highlight: switching from it to Highlight is a change
 * (#13703 follow-up, #13380).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore, type ViewerState } from '@/store';
import type { TourStepContext } from '../types';
import { CLASH_TOUR } from './clash';

const step = CLASH_TOUR.steps.find((candidate) => candidate.id === 'focus-mode');

/** The store's state with `clashFocusMode` forced, including values its type rules out. */
function withMode(mode: string): ViewerState {
  const state = { ...useViewerStore.getState() };
  Reflect.set(state, 'clashFocusMode', mode);
  return state;
}

/** Arms the step on `from`, then reads its gate on `to`. */
function gateAfter(from: string, to: string): boolean {
  assert.ok(step?.arm && step.gate?.predicate, 'the focus-mode step arms and has a predicate gate');
  const ctx: TourStepContext = { baseline: {}, artifacts: new Map() };
  step.arm(withMode(from), ctx);
  return step.gate.predicate(withMode(to), ctx);
}

describe('clash tour focus-mode step', () => {
  it('completes on a switch between known modes, and not before', () => {
    assert.equal(gateAfter('ghost', 'ghost'), false, 'staying on Ghost does not complete the step');
    assert.equal(gateAfter('ghost', 'isolate'), true, 'Ghost to Isolate completes the step');
    assert.equal(gateAfter('ghost', 'highlight'), true, 'Ghost to Highlight completes the step');
  });

  it('counts a switch to Highlight from an unknown start mode as a change', () => {
    assert.equal(gateAfter('legacy-mode', 'highlight'), true, 'unknown to Highlight completes the step');
    assert.equal(gateAfter('legacy-mode', 'legacy-mode'), false, 'staying on the unknown mode does not complete it');
  });
});
