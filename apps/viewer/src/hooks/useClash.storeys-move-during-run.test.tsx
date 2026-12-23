/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14707: a clash run reads geometry over many yields, and Exploded moves meshes in place. Two coincident
 * walls stand on different storeys, so they clash in Stacked and are 7 m apart in Exploded. Storeys that
 * move once the run has compared the element boxes must not leave a clash out, or one in that is gone.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser } from '@ifc-lite/parser';
import type { ClashResult, ClashRule } from '@ifc-lite/clash';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { ClashNamespace, createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { useViewerStore, type FederatedModel } from '@/store';
import type { LevelDisplayMode } from '@/store/slices/levelDisplaySlice';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { clashWorkerWasmBuilt, installClashWorker } from '@/test/clash-worker-fixture';
import { StoreyLift } from '@/test/storey-lift-fixture';
import { useClash } from './useClash.js';

const BODY = [
  "#1=IFCWALL('0aaaTW4LLX4xv5uCqZZG05',$,'Lower wall',$,$,$,$,$,.STANDARD.);",
  "#2=IFCWALL('0bbbTW4LLX4xv5uCqZZG05',$,'Upper wall',$,$,$,$,$,.STANDARD.);",
  '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#11=IFCUNITASSIGNMENT((#10));',
  "#12=IFCPROJECT('0pppTW4LLX4xv5uCqZZG05',$,'P',$,$,$,$,$,#11);",
  "#13=IFCBUILDING('0qqqTW4LLX4xv5uCqZZG05',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#14=IFCBUILDINGSTOREY('0rrrTW4LLX4xv5uCqZZG05',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
  "#15=IFCBUILDINGSTOREY('0sssTW4LLX4xv5uCqZZG05',$,'Upper',$,$,$,$,$,.ELEMENT.,3.);",
  "#16=IFCRELAGGREGATES('0tttTW4LLX4xv5uCqZZG05',$,$,$,#12,(#13));",
  "#17=IFCRELAGGREGATES('0uuuTW4LLX4xv5uCqZZG05',$,$,$,#13,(#14,#15));",
  "#18=IFCRELCONTAINEDINSPATIALSTRUCTURE('0vvvTW4LLX4xv5uCqZZG05',$,$,$,(#1),#14);",
  "#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0wwwTW4LLX4xv5uCqZZG05',$,$,$,(#2),#15);",
];
const RULE: ClashRule = { id: 'all', name: 'All elements', a: '*', mode: 'hard' };

function parse(lines: string[]) {
  const text = ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

/** A unit box at the origin. */
function box(expressId: number): MeshData {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  return { expressId, ifcType: 'IfcWall', positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1] };
}

let api: ReturnType<typeof useClash>;
let root: Root | null = null;
let restoreWorker = () => {};
/** Called at the point of the run where the storeys can move. */
let midRun = () => {};
let reached = 0;
let setViewportReady: (ready: boolean) => void;

function Harness({ worker }: { worker: boolean }) {
  const [ready, setReady] = useState(true);
  setViewportReady = setReady;
  api = useClash();
  return <StoreyLift ready={ready} onRenderer={(renderer) => { if (worker) setGlobalRendererRef({ current: renderer }); }} />;
}

const upperWallAt = () => useViewerStore.getState().models.get('A')!.geometryResult!.meshes[1].positions[1];
/** Switch the storeys and wait until the meshes have moved, also from inside a run. */
function show(mode: LevelDisplayMode): void {
  const at = mode === 'exploded' ? 7 : 0;
  flushSync(() => useViewerStore.setState({ levelDisplayMode: mode, explodedGap: 10 }));
  for (let i = 0; i < 5 && upperWallAt() !== at; i++) flushSync(() => {});
  assert.equal(upperWallAt(), at, 'setup: the upper wall moved');
}

const edit = () => useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));

async function mount(worker: boolean, cachedModel: boolean): Promise<void> {
  useViewerStore.getState().clearAllModels();
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const coordinateInfo: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const model = async (id: string, lines: string[], meshes: MeshData[]) => ({
    id, name: `${id}.ifc`, ifcDataStore: await parse(lines), visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 0, fileSize: 0,
    geometryResult: { meshes, totalTriangles: 12 * meshes.length, totalVertices: 8 * meshes.length, coordinateInfo },
    idOffset: useViewerStore.getState().registerModelOffset(id, 99), maxExpressId: 99,
  }) as FederatedModel;
  const models = new Map([['A', await model('A', BODY, [box(1), box(2)])]]);
  if (cachedModel) {
    const b = await model('B', BODY.slice(0, 1), []);
    setOpfsAnalysisBacking(b.ifcDataStore!, { flatEvidence: [], readMeshes: async () => { midRun(); return []; } });
    models.set('B', b);
  }
  useViewerStore.setState({ models, activeModelId: 'A', levelDisplayMode: 'stacked' });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root!.render(<Harness worker={worker} />); });
}

afterEach(async () => {
  restoreWorker();
  restoreWorker = () => {};
  midRun = () => {};
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  setGlobalRendererRef({ current: null });
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ levelDisplayMode: 'stacked', appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null });
});

/** What a run found, in a form two runs can be compared by. */
const findings = (result: ClashResult | null) => result!.clashes.map(({ id, status, distance, bounds, point }) => ({ id, status, distance, bounds, point }));

const RUNS = [
  // The worker has the boxes of all elements when it gets this request; the triangles are read after it.
  { what: 'a worker run', worker: 'broadSetCatalog', cachedModel: false, detect: () => api.run([RULE]) },
  { what: 'a worker duplicate scan', worker: 'dupSweep', cachedModel: false, detect: () => api.runDuplicates() },
  // Without workers: the engine reports the narrow phase once the boxes are compared.
  { what: 'a main-thread run', worker: null, cachedModel: false, detect: () => api.run([RULE]) },
  // Without workers a scan waits only for cached models, here for one read after the walls.
  { what: 'a main-thread duplicate scan', worker: null, cachedModel: true, detect: () => api.runDuplicates() },
] as const;

describe('storeys that move while a clash run is going (#14707)', () => {
  for (const { what, worker, cachedModel, detect } of RUNS) {
    for (const [from, moves] of [['exploded', ['stacked']], ['stacked', ['exploded']], ['stacked', ['exploded', 'stacked']]] as const) {
      const shown = moves[moves.length - 1];
      it(`${what} finds what is shown: ${[from, ...moves].join(', then ')}`, async (t) => {
        if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await mount(worker !== null, cachedModel);
        if (worker) restoreWorker = installClashWorker((type) => { if (type === worker) midRun(); });
        else if (!cachedModel) {
          restoreWorker = useViewerStore.subscribe((s, prev) => {
            if (s.clashProgress !== prev.clashProgress && s.clashProgress?.phase === 'narrow' && s.clashProgress.done === 0) midRun();
          });
        }
        reached = 0;
        midRun = () => { reached++; };
        await act(async () => { show(shown); });
        await act(async () => { await detect(); });
        const undisturbed = findings(useViewerStore.getState().clashResult);
        assert.ok(reached > 0, 'setup: the run passes the point where the storeys will move');
        assert.equal(undisturbed.length, shown === 'stacked' ? 1 : 0, 'setup: the walls clash only in Stacked');

        await act(async () => { show(from); });
        const seq = useViewerStore.getState().clashRunSeq;
        const left: LevelDisplayMode[] = [...moves];
        // Both moves of "there and back" happen at one point: the storeys look the same to a later check.
        midRun = () => { for (const mode of left.splice(0)) show(mode); };
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(left.length, 0, 'setup: the storeys moved during the run');
        assert.equal(state.clashError, null);
        assert.equal(state.clashRunSeq, seq + 1, 'one result is published');
        assert.equal(state.clashRunning, false);
        assert.deepEqual(findings(state.clashResult), undisturbed);
      });
    }
  }

  for (const { what, worker, detect } of RUNS.filter((r) => r.worker)) {
    it(`${what} finds what is shown when a move recorded before it reaches the meshes during it`, async (t) => {
      if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(true, false);
      restoreWorker = installClashWorker((type) => { if (type === worker) midRun(); });
      await act(async () => { show('exploded'); });
      await act(async () => { setViewportReady(false); });
      await act(async () => { useViewerStore.setState({ levelDisplayMode: 'stacked' }); });
      const recorded = useViewerStore.getState().appliedEntityLevelOffsets;
      assert.equal(upperWallAt(), 7, 'setup: the move is recorded, the mesh has not moved');
      const seq = useViewerStore.getState().clashRunSeq;
      midRun = () => { midRun = () => {}; assert.equal(upperWallAt(), 7); flushSync(() => setViewportReady(true)); show('stacked'); };
      await act(async () => { await detect(); });
      const state = useViewerStore.getState();
      assert.equal(state.appliedEntityLevelOffsets, recorded, 'setup: only the meshes moved during the run');
      assert.equal(state.clashError, null);
      assert.equal(state.clashRunSeq, seq + 1, 'one result is published');
      assert.equal(state.clashResult!.clashes.length, 1);
    });
  }

  /** Runs clash.analyze on the walls; `midRun` is called once the boxes are compared. */
  async function analyze(t: TestContext) {
    await mount(false, false);
    const run = ClashNamespace.prototype.run;
    t.mock.method(ClashNamespace.prototype, 'run', function (this: ClashNamespace, ...[elements, rules, options]: Parameters<typeof run>) {
      return run.call(this, elements, rules, { ...options, onProgress: (p) => { options?.onProgress?.(p); if (p.phase === 'narrow' && p.done === 0) midRun(); } });
    });
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    const input = { rules: [{ id: 'walls', name: 'Walls', a: 'IfcWall', b: 'IfcWall', mode: 'hard', tolerance: 0, clearance: 0 }] };
    await act(async () => { show('exploded'); });
    return async () => {
      let out: Awaited<ReturnType<typeof dispatchMainViewerTool>> | undefined;
      await act(async () => { out = await dispatchMainViewerTool(host, 'viewer_operation_inspect', { model_id: 'A', operation_id: 'clash.analyze', input }); });
      return out;
    };
  }

  it('the agent operation clash.analyze finds what is shown', async (t) => {
    const dispatch = await analyze(t);
    midRun = () => { midRun = () => {}; show('stacked'); };
    const out = await dispatch();
    assert.equal(out!.isError, false, out!.text);
    assert.equal(upperWallAt(), 0, 'setup: the storeys moved during the run');
    assert.equal((out!.structured as { result: { result: ClashResult } }).result.result.clashes.length, 1);
  });

  it('clash.analyze answers that the model changed, not that it was cancelled, when an edit came with the move', async (t) => {
    const dispatch = await analyze(t);
    midRun = () => { midRun = () => {}; show('stacked'); edit(); };
    const out = await dispatch();
    assert.equal(out!.isError, true);
    assert.match(out!.text, /Geometry or placement changed during clash analysis/);
    assert.doesNotMatch(out!.text, /cancel/i);
  });

  it('an edit made while a restarted run waits for the meshes ends it', async () => {
    await mount(false, true);
    const seq = useViewerStore.getState().clashRunSeq;
    let reads = 0;
    let editedAfter = 0;
    midRun = () => {
      if (++reads > 1) return;
      flushSync(() => setViewportReady(false));
      flushSync(() => useViewerStore.setState({ levelDisplayMode: 'exploded', explodedGap: 10 }));
      for (let i = 0; i < 5 && !useViewerStore.getState().pendingMeshTranslations; i++) flushSync(() => {});
      assert.ok(useViewerStore.getState().pendingMeshTranslations?.size, 'setup: the move is pending');
      // The run waits up to four frames for the meshes; the edit lands in the second.
      requestAnimationFrame(() => requestAnimationFrame(() => { editedAfter = reads; edit(); }));
    };
    await act(async () => { await api.run([RULE]); });
    assert.equal(editedAfter, 1, 'setup: the edit came before the second read');
    assert.equal(useViewerStore.getState().clashRunSeq, seq, 'nothing is published');
    assert.equal(useViewerStore.getState().clashRunning, false);
  });

  it('an edit made while the first read waits for the meshes ends the run', async () => {
    await mount(false, false);
    await act(async () => { setViewportReady(false); });
    await act(async () => { useViewerStore.setState({ levelDisplayMode: 'exploded', explodedGap: 10 }); });
    assert.ok(useViewerStore.getState().pendingMeshTranslations?.size, 'setup: the move is pending');
    const seq = useViewerStore.getState().clashRunSeq;
    let waits = 0;
    let editedInWait = 0;
    const frame = globalThis.requestAnimationFrame;
    // The run waits one frame to paint, then up to four for the meshes; the edit lands in the second of those.
    globalThis.requestAnimationFrame = (callback) => { if (++waits === 3) { editedInWait = waits; edit(); } return frame(callback); };
    try {
      await act(async () => { await api.run([RULE]); });
    } finally {
      globalThis.requestAnimationFrame = frame;
    }
    assert.equal(editedInWait, 3, 'setup: the edit came during the wait');
    assert.equal(useViewerStore.getState().clashRunSeq, seq, 'nothing is published');
    assert.equal(useViewerStore.getState().clashRunning, false);
  });

  it('cancelling a run that starts over ends it', async () => {
    await mount(false, true);
    const seq = useViewerStore.getState().clashRunSeq;
    let reads = 0;
    midRun = () => { reads++; show(reads % 2 ? 'exploded' : 'stacked'); if (reads === 3) api.cancelRun(); };
    await act(async () => { await api.run([RULE]); });
    assert.equal(reads, 3, 'no further attempt after the cancel');
    assert.equal(useViewerStore.getState().clashRunSeq, seq);
    assert.equal(useViewerStore.getState().clashRunning, false);
  });
});
