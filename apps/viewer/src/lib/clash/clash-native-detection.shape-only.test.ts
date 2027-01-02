/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The panel disables its run buttons on a shape-only retained model, but a re-run (the stale-result
 * banner, the header action, the native run agent tool) calls the runners directly. Each runner must refuse too (#12605).
 */

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import type { RetainedGeometrySummary } from '@/store/retainedGeometry';
import { createClashDetection } from './clash-native-detection.js';
import { rerunClashRequest, type ClashRunRequest } from './run-request.js';

const SHAPE_ONLY: RetainedGeometrySummary = {
  kernel: 'retained', candidates: 1, started: true, published: 0, refused: [], cancelled: 0, obligationsUnmet: [], completeness: 'incomplete',
};

describe('clash runners on a shape-only model (#12605)', () => {
  let initial: ReturnType<typeof useViewerStore.getState>;
  before(() => { initial = useViewerStore.getState(); });
  afterEach(() => useViewerStore.setState(initial, true));
  const newRunner = () => createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation: () => {} });

  for (const kind of ['host', 'all', 'matrix', 'duplicates', 'preset'] as const) {
    it(`a re-run of a ${kind} run refuses and publishes nothing`, async () => {
      const presets = useViewerStore.getState().clashPresets.map((p) => ({ ...p, enabled: true }));
      useViewerStore.setState({
        models: new Map([['m', { retainedGeometry: SHAPE_ONLY }]]) as never,
        clashPresets: presets,
        clashHostRules: {
          name: 'Round',
          rules: [{
            id: 'r', name: 'R', a: { slots: ['m'], selector: '*' }, b: null,
            mode: 'hard', tolerance: 0, clearance: null, reportTouch: false, severity: 'major', enabled: true,
          }],
        },
      });
      const request: ClashRunRequest = kind === 'preset' ? { kind, presetId: presets[0]!.id, name: 'P' } : { kind };
      const seq = useViewerStore.getState().clashRunSeq;
      await rerunClashRequest(request, newRunner());
      const state = useViewerStore.getState();
      assert.match(state.clashError ?? '', /shape-only/);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.equal(state.clashRunSeq, seq, 'no result was published');
      assert.equal(state.clashRunning, false);
    });
  }

  for (const kind of ['all', 'duplicates'] as const) {
    it(`control: a ${kind} run on a complete retained model is not refused as shape-only`, async () => {
      useViewerStore.setState({ models: new Map([['m', { retainedGeometry: { ...SHAPE_ONLY, published: 1, completeness: 'complete' } }]]) as never });
      await rerunClashRequest({ kind }, newRunner());
      // This fixture has no meshes, so the run gets past the gate and stops at the no-geometry refusal.
      const state = useViewerStore.getState();
      assert.match(state.clashError ?? '', /No model geometry/);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.equal(state.clashRunning, false);
    });
  }

  it('refuses unreadable STEP input with validation.modelInput while allowing unread-record models past the gate', async () => {
    const { IfcParser } = await import('@ifc-lite/parser');
    const badBytes = new TextEncoder().encode("ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n#1=IFCWALL('0Wall0000000000000000a',$,'W',$,$,$,$,$,$);\n/*\0*/\nENDSEC;\nEND-ISO-10303-21;");
    const badStore = await new IfcParser().parseColumnar(badBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    useViewerStore.setState({ models: new Map([['m', { ifcDataStore: badStore }]]) as never });
    await rerunClashRequest({ kind: 'all' }, newRunner());
    assert.match(useViewerStore.getState().clashError ?? '', /Model not evaluated/);
    assert.equal(useViewerStore.getState().clashErrorKind, 'parse-failed');

    const unreadBytes = new TextEncoder().encode("ISO-10303-21;\nHEADER;FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n#1=IFCWALL('0Wall0000000000000000a',$,'W',$,$,$,$,$,$);\n#999999999999=IFCDOOR('0Door0000000000000000a',$,'D',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;");
    const unreadStore = await new IfcParser().parseColumnar(unreadBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    useViewerStore.setState({ models: new Map([['m', { ifcDataStore: unreadStore }]]) as never });
    await rerunClashRequest({ kind: 'all' }, newRunner());
    // Passes the input gate and stops at the fixture's lack of meshes instead of hard-refusing.
    assert.match(useViewerStore.getState().clashError ?? '', /No model geometry/);
  });
});
