/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The panel disables its run buttons on a shape-only retained model, but a re-run (the stale-result
 * banner, the header action, an agent tool) calls the runners directly. Each runner must refuse too.
 */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import type { RetainedGeometrySummary } from '@/store/retainedGeometry';
import { createClashDetection } from './clash-native-detection.js';
import { rerunClashRequest, type ClashRunRequest } from './run-request.js';

const SHAPE_ONLY: RetainedGeometrySummary = {
  kernel: 'retained', candidates: 1, started: true, published: 0, refused: [], cancelled: 0, obligationsUnmet: [], completeness: 'incomplete',
};

describe('clash runners on a shape-only model', () => {
  afterEach(() => useViewerStore.setState({ models: new Map(), clashHostRules: null, clashError: null, clashErrorKind: null, clashRunning: false }));

  const requests: ClashRunRequest[] = [
    { kind: 'host' }, { kind: 'all' }, { kind: 'matrix' }, { kind: 'duplicates' }, { kind: 'preset', presetId: 'p', name: 'P' },
  ];
  for (const request of requests) {
    it(`a re-run of a ${request.kind} run refuses without starting`, async () => {
      useViewerStore.setState({
        models: new Map([['m', { retainedGeometry: SHAPE_ONLY }]]) as never,
        clashHostRules: {
          name: 'Round',
          rules: [{
            id: 'r', name: 'R', a: { slots: ['m'], selector: '*' }, b: null,
            mode: 'hard', tolerance: 0, clearance: null, reportTouch: false, severity: 'major', enabled: true,
          }],
        },
      });
      const runner = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation: () => {} });
      const running: boolean[] = [];
      const unsubscribe = useViewerStore.subscribe((s) => running.push(s.clashRunning));
      try {
        await rerunClashRequest(request, runner);
      } finally {
        unsubscribe();
      }
      const state = useViewerStore.getState();
      assert.match(state.clashError ?? '', /shape-only/);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.ok(!running.includes(true), 'the run never started');
    });
  }
});
