/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14707: a clash run reads geometry over many yields, and Exploded moves meshes in place. Two coincident
 * walls stand on different storeys, so they clash in Stacked and are 7 m apart in Exploded. Storeys that
 * move once the run has compared the element boxes must not leave a clash out, or one in that is gone.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { StoreApi } from 'zustand';
import { IfcParser } from '@ifc-lite/parser';
import { clashMemberKey, type ClashResult, type ClashRule } from '@ifc-lite/clash';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { ClashNamespace, createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '@/sdk/local-backend';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import type { ClashExclusionRule } from '@/lib/clash/exclusions';
import { useViewerStore, type FederatedModel } from '@/store';
import type { LevelDisplayMode } from '@/store/slices/levelDisplaySlice';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { clashWorkerWasmBuilt, installClashWorker } from '@/test/clash-worker-fixture';
import { releaseVerifiedGeometry, startGeometryBacking, stopGeometryBacking, type ReleaseState } from '@/lib/geometry-backing/active-backing';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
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
  useViewerStore.setState({ levelDisplayMode: 'stacked', appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, clashExclusions: [] });
});

const MODELS_CHANGED = /models changed during the run/;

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

/** Call `midRun` at the point named in `RUNS`; a cached model calls it itself. Returns what takes it down. */
function atMidRun(worker: string | null, cachedModel: boolean): () => void {
  if (worker) return installClashWorker((type) => { if (type === worker) midRun(); });
  if (cachedModel) return () => {};
  return useViewerStore.subscribe((s, prev) => {
    if (s.clashProgress?.phase === 'narrow' && prev.clashProgress?.phase !== 'narrow') midRun();
  });
}

describe('storeys that move while a clash run is going (#14707)', () => {
  for (const { what, worker, cachedModel, detect } of RUNS) {
    for (const [from, moves] of [['exploded', ['stacked']], ['stacked', ['exploded']], ['stacked', ['exploded', 'stacked']]] as const) {
      const shown = moves[moves.length - 1];
      it(`${what} finds what is shown: ${[from, ...moves].join(', then ')}`, async (t) => {
        if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await mount(worker !== null, cachedModel);
        restoreWorker = atMidRun(worker, cachedModel);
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
        const calm = reached;
        reached = 0;
        midRun = () => { reached++; for (const mode of left.splice(0)) show(mode); };
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(left.length, 0, 'setup: the storeys moved during the run');
        assert.equal(reached, calm + 1, 'the read was cut short at that point and done once more');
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

  for (const [change, apply] of [
    ['a model is replaced under its id', (other: FederatedModel) => {
      const models = new Map(useViewerStore.getState().models);
      models.set('A', { ...models.get('A')!, ifcDataStore: other.ifcDataStore });
      return models;
    }],
    ['a model is added', (other: FederatedModel) => new Map(useViewerStore.getState().models).set('C', other)],
  ] as const) {
    for (const { what, worker, cachedModel, detect } of RUNS) {
      it(`${what} is not repeated on other models than its rules were made for: ${change}`, async (t) => {
        if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await mount(worker !== null, cachedModel);
        const store = await parse(BODY);
        const other = { ...useViewerStore.getState().models.get('A')!, id: 'C', name: 'C.ifc', ifcDataStore: store,
          idOffset: useViewerStore.getState().registerModelOffset('C', 99) } as FederatedModel;
        other.geometryResult = { ...other.geometryResult!, meshes: [box(other.idOffset! + 1), box(other.idOffset! + 2)] };
        restoreWorker = atMidRun(worker, cachedModel);
        const seq = useViewerStore.getState().clashRunSeq;
        let changes = 0;
        midRun = () => {
          if (changes++) return;
          flushSync(() => useViewerStore.setState({ models: apply(other) }));
          show('exploded');
        };
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(changes, 1, 'the changed models are not read');
        assert.match(state.clashError ?? '', MODELS_CHANGED);
        assert.equal(state.clashErrorKind, 'unavailable');
        assert.equal(state.clashRunSeq, seq, 'nothing is published');
        assert.equal(state.clashRunning, false);
      });
    }
  }

  for (const { what, worker, detect } of RUNS.filter((r) => r.worker)) {
    for (const [from, to] of [['stacked', 'exploded'], ['exploded', 'stacked']] as const) {
      it(`${what} finds what is shown when the storeys move while its report is prepared: ${from}, then ${to}`, async (t) => {
        if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await mount(true, false);
        let reads = 0;
        restoreWorker = installClashWorker((type) => { if (type === worker) reads++; });
        await act(async () => { show(from); });
        const seq = useViewerStore.getState().clashRunSeq;
        // Preparing the report starts with the exclusion rules, after the workers are done.
        midRun = () => { midRun = () => {}; assert.equal(reads, 1); show(to); };
        const rule: ClashExclusionRule = { get id() { midRun(); return 'other'; }, kind: 'typePair', a: 'IfcDoor', b: 'IfcWindow', enabled: true, label: '', createdAt: 0 };
        useViewerStore.setState({ clashExclusions: [rule] });
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(state.clashError, null);
        assert.equal(state.clashRunSeq, seq + 1, 'one result is published');
        assert.equal(state.clashResult!.clashes.length, to === 'stacked' ? 1 : 0);
        assert.equal(reads, 2, 'the geometry was read once more');
      });
    }
  }

  /** A rule that names its elements by number, as set filters resolve it for the model that is loaded then. */
  const wallRule = (a: number, b: number): ClashRule =>
    ({ id: `${a}-${b}`, name: 'Two walls', a: '*', b: '*', mode: 'hard', membersA: [clashMemberKey('A', a)], membersB: [clashMemberKey('A', b)] });
  const WALLS = ['0aaaTW4LLX4xv5uCqZZG05', '0bbbTW4LLX4xv5uCqZZG05'] as const;
  const NEW_WALLS = ['1aaaTW4LLX4xv5uCqZZG05', '1bbbTW4LLX4xv5uCqZZG05'] as const;
  const replaceModel = async () => {
    const store = await parse(BODY.map((line) => line.replace(WALLS[0], NEW_WALLS[0]).replace(WALLS[1], NEW_WALLS[1])));
    return () => flushSync(() => useViewerStore.setState((s) => ({ models: new Map(s.models).set('A', { ...s.models.get('A')!, ifcDataStore: store }) })));
  };

  it('rules for the old model never meet the new one, and a new run with new rules works', async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await mount(true, false);
    const replace = await replaceModel();
    restoreWorker = atMidRun('broadSetCatalog', false);
    const seq = useViewerStore.getState().clashRunSeq;
    let reads = 0;
    midRun = () => { if (++reads === 1) { replace(); show('exploded'); show('stacked'); } };
    await act(async () => { await api.run([wallRule(1, 2)]); });
    assert.equal(reads, 1, 'the new model is not read');
    assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
    assert.equal(useViewerStore.getState().clashRunSeq, seq, 'nothing is published');
    await act(async () => { await api.run([wallRule(2, 1)]); });
    assert.equal(useViewerStore.getState().clashRunSeq, seq + 1);
    const { clashes } = useViewerStore.getState().clashResult!;
    assert.deepEqual(clashes.map(({ rule, a, b }) => [rule, a.key, b.key]), [['2-1', NEW_WALLS[1], NEW_WALLS[0]]]);
  });

  for (const { what, worker, cachedModel, detect } of RUNS) {
    it(`${what} says that a model was replaced, also when no storey moved, and stays silent when all were closed`, async (t) => {
      if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(worker !== null, cachedModel);
      const replace = await replaceModel();
      restoreWorker = atMidRun(worker, cachedModel);
      await act(async () => { await detect(); });
      const { clashRunSeq: seq, clashResult: before } = useViewerStore.getState();
      assert.equal(before!.clashes.length, 1, 'setup: an earlier report is shown');
      midRun = () => { midRun = () => {}; replace(); };
      await act(async () => { await detect(); });
      assert.equal(useViewerStore.getState().clashRunSeq, seq, 'nothing is published');
      assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
      assert.equal(useViewerStore.getState().clashRunning, false);

      midRun = () => { midRun = () => {}; flushSync(() => useViewerStore.getState().clearAllModels()); };
      await act(async () => { await detect(); });
      assert.equal(useViewerStore.getState().clashError, null);
      assert.equal(useViewerStore.getState().clashRunning, false);
    });
  }

  it('a model replaced while a worker run waits for a stored one ends the run, also when no storey moved', async (t) => {
    if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
    await mount(true, true);
    const replace = await replaceModel();
    restoreWorker = installClashWorker(() => {});
    const seq = useViewerStore.getState().clashRunSeq;
    midRun = replace;
    await act(async () => { await api.run([wallRule(1, 2)]); });
    assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
    assert.equal(useViewerStore.getState().clashRunSeq, seq, 'nothing is published');
    assert.equal(useViewerStore.getState().clashRunning, false);
  });

  for (const { what, worker, cachedModel, detect } of RUNS) {
    it(`${what} gives up with a message when the storeys never stand still`, async (t) => {
      if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(worker !== null, cachedModel);
      restoreWorker = atMidRun(worker, cachedModel);
      const seq = useViewerStore.getState().clashRunSeq;
      let moves = 0;
      midRun = () => { if (moves < 12) show(++moves % 2 ? 'exploded' : 'stacked'); };
      await act(async () => { await detect(); });
      const state = useViewerStore.getState();
      assert.equal(moves, 5, 'the number of reads is limited');
      assert.equal(state.clashRunSeq, seq, 'nothing is published');
      assert.match(state.clashError ?? '', /storeys kept moving/);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.equal(state.clashRunning, false);

      midRun = () => {};
      await act(async () => { show('stacked'); });
      await act(async () => { await detect(); });
      assert.equal(useViewerStore.getState().clashError, null, 'a new run works once they stand still');
      assert.equal(useViewerStore.getState().clashRunSeq, seq + 1);
      assert.equal(useViewerStore.getState().clashResult!.clashes.length, 1);
    });
  }

  /** Runs clash.analyze on the walls; `midRun` is called once the boxes are compared. */
  async function analyze(t: TestContext) {
    await mount(false, false);
    const run = ClashNamespace.prototype.run;
    t.mock.method(ClashNamespace.prototype, 'run', function (this: ClashNamespace, ...[elements, rules, options]: Parameters<typeof run>) {
      let compared = false;
      return run.call(this, elements, rules, { ...options, onProgress: (p) => {
        options?.onProgress?.(p);
        if (p.phase === 'narrow' && !compared) { compared = true; midRun(); }
      } });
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

  it('clash.analyze answers that the storeys kept moving when they never stand still', async (t) => {
    const dispatch = await analyze(t);
    let moves = 0;
    midRun = () => { if (moves < 12) show(++moves % 2 ? 'stacked' : 'exploded'); };
    const out = await dispatch();
    assert.equal(moves, 5, 'the number of reads is limited');
    assert.equal(out!.isError, true);
    assert.match(out!.text, /storeys kept moving/);
  });

  for (const pending of [false, true]) {
    it(`clash.analyze is not disturbed by another model whose storeys ${pending ? 'have pending moves' : 'never stand still'}`, async (t) => {
      const dispatch = await analyze(t);
      const other = { store: useViewerStore.getState().models.get('A')!.ifcDataStore!, geometryRefs: new Map<number, object>() };
      const moveOther = (y: number) => flushSync(() => useViewerStore.setState((s) => ({
        // Every move writes a new entry for each model, also for one that stands still.
        appliedEntityLevelOffsets: new Map([...s.appliedEntityLevelOffsets].map(([id, entry]) => [id, { ...entry, offsets: new Map(entry.offsets) }] as const))
          .set('other', { ...other, offsets: new Map([[5000, y]]) }),
      })));
      let reads = 0;
      if (pending) {
        await act(async () => { setViewportReady(false); });
        await act(async () => { useViewerStore.setState({ pendingMeshTranslations: new Map([[5000, [0, 0, 1]]]) }); });
        midRun = () => { reads++; flushSync(() => useViewerStore.setState({ pendingMeshTranslations: null })); };
      } else {
        midRun = () => { reads++; moveOther(reads); };
      }
      const out = await dispatch();
      assert.equal(out!.isError, false, out!.text);
      assert.equal(reads, 1, 'the model it reads stands still');
    });
  }

  it('clash.analyze repeats its read when another model was replaced along with the move', async (t) => {
    const dispatch = await analyze(t);
    const store = await parse(BODY);
    await act(async () => { useViewerStore.setState((s) => ({ models: new Map(s.models).set('C', { ...s.models.get('A')!, id: 'C', idOffset: 500 }) })); });
    midRun = () => {
      midRun = () => {};
      flushSync(() => useViewerStore.setState((s) => ({ models: new Map(s.models).set('C', { ...s.models.get('C')!, ifcDataStore: store }) })));
      show('stacked');
    };
    const out = await dispatch();
    assert.equal(out!.isError, false, out!.text);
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
    assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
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
    assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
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

  const setPending = async (to: LevelDisplayMode) => {
    await act(async () => { setViewportReady(false); });
    await act(async () => { useViewerStore.setState({ levelDisplayMode: to, explodedGap: 10 }); });
    assert.ok(useViewerStore.getState().pendingMeshTranslations?.size, 'setup: the move is pending');
  };

  for (const [from, to] of [['stacked', 'exploded'], ['exploded', 'stacked']] as const) {
    it(`#14803 both engines find the same while a move is still pending: ${from}, then ${to}`, async (t) => {
      if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      const found: Record<string, ReturnType<typeof findings>[]> = {};
      for (const worker of [true, false]) {
        await mount(worker, false);
        let used = 0;
        restoreWorker = worker ? installClashWorker(() => { used++; }) : () => {};
        await act(async () => { show(from); });
        await setPending(to);
        const results = [];
        for (const detect of [() => api.run([RULE]), () => api.runDuplicates()]) {
          await act(async () => { await detect(); });
          assert.equal(useViewerStore.getState().clashError, null);
          results.push(findings(useViewerStore.getState().clashResult));
        }
        found[worker ? 'worker' : 'main thread'] = results;
        assert.equal(used > 0, worker, 'setup: the engine that is meant to run');
        assert.equal(upperWallAt(), from === 'exploded' ? 7 : 0, 'setup: the mesh never moved');
        restoreWorker();
        restoreWorker = () => {};
        const mounted = root!;
        root = null;
        await act(async () => mounted.unmount());
        setGlobalRendererRef({ current: null });
        useViewerStore.setState({ pendingMeshTranslations: null, appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(), levelDisplayMode: 'stacked' });
      }
      const pairs = (results: ReturnType<typeof findings>[]) => results.map((clashes) => clashes.map(({ id }) => id));
      assert.deepEqual(pairs(found.worker), pairs(found['main thread']));
      for (const clashes of found.worker) assert.equal(clashes.length, to === 'stacked' ? 1 : 0, 'what the storeys show once they stand');
    });
  }

  for (const worker of [true, false]) {
    for (const when of ['while its rules are made', 'after its rules are made'] as const) {
      it(`#14803 a ${worker ? 'worker' : 'main-thread'} run ends when a model is replaced ${when}`, async (t) => {
        if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        await mount(worker, false);
        const replace = await replaceModel();
        restoreWorker = worker ? installClashWorker(() => {}) : () => {};
        const { clashPresets, clashRunSeq: seq } = useViewerStore.getState();
        t.after(() => useViewerStore.setState({ clashPresets }));
        useViewerStore.setState({ clashPresets: [{ id: 'walls', name: 'Walls', a: '*', b: '*', enabled: true, builtin: false,
          filterA: [{ combinator: 'AND', rules: [{ kind: 'ifcType', op: 'in', values: ['IfcWall'] }] }] } as never] });
        const old = useViewerStore.getState().models.get('A')!.ifcDataStore;
        await act(async () => { await api.runPreset('walls'); });
        assert.equal(useViewerStore.getState().clashRunSeq, seq + 1, `setup: undisturbed it publishes, ${useViewerStore.getState().clashError}`);
        const frame = globalThis.requestAnimationFrame;
        let replaced = 0;
        // The first frame a run waits for comes after its rules are made, and before it reads.
        if (when === 'after its rules are made') globalThis.requestAnimationFrame = (callback) => { if (!replaced++) replace(); return frame(callback); };
        try {
          await act(async () => {
            const running = api.runPreset('walls');
            if (when === 'while its rules are made') { assert.equal(replaced++, 0); replace(); }
            await running;
          });
        } finally {
          globalThis.requestAnimationFrame = frame;
        }
        assert.ok(replaced > 0 && useViewerStore.getState().models.get('A')!.ifcDataStore !== old, 'setup: the model was replaced');
        assert.match(useViewerStore.getState().clashError ?? '', MODELS_CHANGED);
        assert.equal(useViewerStore.getState().clashErrorKind, 'unavailable');
        assert.equal(useViewerStore.getState().clashRunSeq, seq + 1, 'nothing is published');
        assert.equal(useViewerStore.getState().clashRunning, false);
      });
    }
  }

  const moveModel = () => useViewerStore.setState((s) => ({ modelPlacement: { ...s.modelPlacement, revision: s.modelPlacement.revision + 1 } }));
  const addModel = () => useViewerStore.setState((s) => ({ models: new Map(s.models).set('C', { ...s.models.get('A')!, id: 'C', name: 'C.ifc', idOffset: 500 }) }));
  for (const { what, detect } of RUNS.filter((r) => r.worker)) {
    for (const [change, apply] of [['a model is moved', moveModel], ['a model is added', addModel]] as const) {
      it(`#14803 ${what} says why it ended when ${change} while the elements are collected`, async (t) => {
        await mount(true, false);
        let requests = 0;
        restoreWorker = installClashWorker(() => { requests++; });
        const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!;
        const getName = entities.getName.bind(entities);
        let changes = 0;
        t.mock.method(entities, 'getName', (id: number) => { if (!changes++) apply(); return getName(id); });
        const seq = useViewerStore.getState().clashRunSeq;
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.ok(changes > 0, 'setup: the change came while the elements were collected');
        assert.equal(requests, 0, 'setup: no worker was asked yet');
        assert.match(state.clashError ?? '', MODELS_CHANGED);
        assert.equal(state.clashErrorKind, 'unavailable');
        assert.equal(state.clashRunSeq, seq, 'nothing is published');
        assert.equal(state.clashRunning, false);
      });
    }
  }

  for (const { what, detect } of RUNS.filter((r) => r.worker)) {
    it(`#14803 ${what} goes on when a model is hidden, collapsed or renamed while the elements are collected`, async (t) => {
      if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(true, false);
      restoreWorker = installClashWorker(() => {});
      const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!;
      const getName = entities.getName.bind(entities);
      for (const change of [
        () => useViewerStore.getState().setModelVisibility('A', false),
        () => useViewerStore.getState().setModelCollapsed('A', true),
        () => useViewerStore.getState().setModelName('A', 'New name'),
      ]) {
        const { models: before, clashRunSeq: seq } = useViewerStore.getState();
        let changes = 0;
        const mocked = t.mock.method(entities, 'getName', (id: number) => { if (!changes++) change(); return getName(id); });
        await act(async () => { await detect(); });
        mocked.mock.restore();
        const state = useViewerStore.getState();
        assert.ok(changes > 0 && state.models !== before, 'setup: the change came while the elements were collected');
        assert.equal(state.clashError, null);
        assert.equal(state.clashRunSeq, seq + 1, 'the result is published');
        assert.equal(state.clashResult!.clashes.length, 1);
      }
    });
  }

  for (const { what, worker, cachedModel, detect } of RUNS) {
    it(`#14803 ${what} says why it ended when a model was taken away and put back`, async (t) => {
      if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(worker !== null, cachedModel);
      restoreWorker = atMidRun(worker, cachedModel);
      const { models, clashRunSeq: seq } = useViewerStore.getState();
      let changes = 0;
      midRun = () => {
        if (changes++) return;
        const without = new Map(models);
        without.delete('A');
        useViewerStore.setState({ models: without });
        useViewerStore.setState({ models });
      };
      await act(async () => { await detect(); });
      const state = useViewerStore.getState();
      assert.equal(changes, 1, 'setup: the change came during the run, and the models were not read again');
      assert.match(state.clashError ?? '', MODELS_CHANGED);
      assert.equal(state.clashRunSeq, seq, 'nothing is published');
      assert.equal(state.clashRunning, false);
    });
  }

  const growRange = (id: string) => useViewerStore.getState().updateModel(id, { maxExpressId: useViewerStore.getState().models.get(id)!.maxExpressId + 1 });
  // The id range decides which instances are the model's own: the ones left out before are missing from what the run has read.
  for (const { what, worker, cachedModel, detect } of [...RUNS, { ...RUNS[2], what: 'a main-thread run over two models', cachedModel: true }]) {
    it(`#14803 ${what} says why it ended when the id range of a model it has read grows`, async (t) => {
      if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(worker !== null, cachedModel);
      restoreWorker = atMidRun(worker, cachedModel);
      const seq = useViewerStore.getState().clashRunSeq;
      let changes = 0;
      midRun = () => { if (!changes++) growRange('A'); };
      await act(async () => { await detect(); });
      const state = useViewerStore.getState();
      assert.equal(changes, 1, 'setup: the range grew during the run, and the models were not read again');
      assert.match(state.clashError ?? '', MODELS_CHANGED);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.equal(state.clashRunSeq, seq, 'nothing is published');
      assert.equal(state.clashRunning, false);
    });
  }

  for (const [id, ends] of [['A', true], ['C', false]] as const) {
    it(`#14803 clash.analyze ${ends ? 'ends when the id range of its model grows' : 'goes on when the id range of another model grows'}`, async (t) => {
      const dispatch = await analyze(t);
      await act(async () => { addModel(); });
      let reads = 0;
      midRun = () => { if (!reads++) growRange(id); };
      const out = await dispatch();
      assert.equal(reads, 1, 'one read');
      assert.equal(out!.isError, ends, out!.text);
      if (ends) assert.match(out!.text, /Geometry or placement changed during clash analysis/);
    });
  }

  /** What a re-mesh that was asked for before the run does when it is ready: a wall gets its new shape, 7 m up. */
  const reshape = (id: string, wall: number) => {
    const mesh = box(wall);
    useViewerStore.getState().replaceEntityMeshes(id, new Map([[wall, [{ ...mesh, positions: mesh.positions.map((v, i) => (i % 3 === 1 ? v + 7 : v)) }]]]), undefined, 'own');
  };
  for (const { what, worker, cachedModel, detect } of [...RUNS, { ...RUNS[2], what: 'a main-thread run over two models', cachedModel: true }]) {
    it(`#14840 ${what} says why it ended when an element it has read gets its new shape`, async (t) => {
      if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
      await mount(worker !== null, cachedModel);
      restoreWorker = atMidRun(worker, cachedModel);
      const { clashRunSeq: seq, mutationVersion } = useViewerStore.getState();
      let changes = 0;
      midRun = () => { if (!changes++) reshape('A', 2); };
      await act(async () => { await detect(); });
      const state = useViewerStore.getState();
      assert.equal(changes, 1, 'setup: the shape came during the run, and the models were not read again');
      assert.equal(state.mutationVersion, mutationVersion, 'setup: the edit itself was made before the run');
      assert.match(state.clashError ?? '', MODELS_CHANGED);
      assert.equal(state.clashErrorKind, 'unavailable');
      assert.equal(state.clashRunSeq, seq, 'nothing is published');
      assert.equal(state.clashRunning, false);
      midRun = () => {};
      await act(async () => { await detect(); });
      assert.equal(useViewerStore.getState().clashError, null);
      assert.equal(useViewerStore.getState().clashResult!.clashes.length, 0, 'the next run reads the new shape');
    });

    for (const [change, apply] of [
      ['recoloured', () => useViewerStore.getState().overrideMeshColors(new Map([[2, [1, 0, 0, 1]]]))],
      ['released from memory', () => { useViewerStore.setState({ boundedGeometryMode: true }); useViewerStore.getState().releaseGeometryMemory(); }],
    ] as const) {
      it(`#14840 ${what} is not ended for changed models when the shapes it has read are ${change}`, async (t) => {
        if (worker && !clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
        t.after(() => useViewerStore.setState({ boundedGeometryMode: false, meshColorBackup: null, pendingMeshColorUpdates: null }));
        await mount(worker !== null, cachedModel);
        restoreWorker = atMidRun(worker, cachedModel);
        const { clashRunSeq: seq, models } = useViewerStore.getState();
        // Releasing acts on the active model's geometry.
        useViewerStore.setState({ geometryResult: models.get('A')!.geometryResult });
        let changes = 0;
        midRun = () => { if (!changes++) apply(); };
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(changes, 1);
        assert.notEqual(state.models.get('A')!.geometryResult, models.get('A')!.geometryResult, 'setup: the model has another geometryResult');
        if (change === 'released from memory' && worker) {
          // Only that the release is not taken for a new shape: what a worker makes of emptied arrays is #14887.
          assert.doesNotMatch(state.clashError ?? '', MODELS_CHANGED);
          return;
        }
        assert.equal(state.clashError, null);
        assert.equal(state.clashRunSeq, seq + 1, 'the result is published');
        assert.equal(state.clashResult!.clashes.length, 1);
      });
    }
  }

  for (const { what, worker, cachedModel, detect } of RUNS) {
    if (!worker) continue;
    for (const [from, to] of [['stacked', 'exploded'], ['exploded', 'stacked']] as const) {
      for (const order of [['move', 'release'], ['release', 'move']] as const) {
        it(`#14887 ${what} finds what is shown or says why not: ${from}, then ${order.join(' and ')}`, async (t) => {
          if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
          await mount(true, cachedModel);
          await act(async () => { show(from); });
          restoreWorker = atMidRun(worker, cachedModel);
          const seq = useViewerStore.getState().clashRunSeq;
          const { meshes } = useViewerStore.getState().models.get('A')!.geometryResult!;
          let changes = 0;
          midRun = () => {
            if (changes++) return;
            for (const step of order) {
              if (step === 'release') releaseCpuMeshBuffers(meshes);
              else flushSync(() => useViewerStore.setState({ levelDisplayMode: to, explodedGap: 10 }));
            }
          };
          await act(async () => { await detect(); });
          const state = useViewerStore.getState();
          assert.ok(changes > 0, 'setup: both happened during the run');
          assert.equal(meshes[1].positions.length, 0, 'setup: the shapes are released');
          assert.equal(state.clashRunning, false);
          // No stored copy to read them from: a result is only right if it is the one for the storeys shown now.
          if (state.clashError === null) assert.equal(state.clashResult!.clashes.length, to === 'stacked' ? 1 : 0);
          else {
            assert.match(state.clashError, /could not be read|geometry was unavailable/);
            assert.equal(state.clashRunSeq, seq, 'nothing is published');
          }
        });
      }
    }
  }

  for (const { what, worker, cachedModel, detect } of RUNS) {
    if (!worker) continue;
    for (const [from, to] of [['stacked', 'exploded'], ['exploded', 'stacked']] as const) {
      for (const when of ['before', 'during'] as const) {
        it(`#14895 ${what} finds what is shown when the storeys move after the shapes were stored and are then released, ${when} it: ${from}, then ${to}`, async (t) => {
          if (!clashWorkerWasmBuilt()) return t.skip('wasm bundle not built');
          await mount(true, cachedModel);
          await act(async () => { show(from); });
          const store = useViewerStore as unknown as StoreApi<ReleaseState>;
          const tap = await startGeometryBacking(store, { database: { name: `${t.name}-${process.pid}`, locks: null } } as never);
          t.after(() => stopGeometryBacking(tap));
          assert.ok((await tap.seal()).every(({ complete }) => complete), 'setup: stored');
          let released: Promise<unknown> | undefined;
          const moveAndRelease = () => {
            if (released) return;
            show(to);
            released = releaseVerifiedGeometry(tap, store, getGlobalRenderer()!);
          };
          restoreWorker = atMidRun(worker, cachedModel);
          if (when === 'before') { moveAndRelease(); await released; } else midRun = moveAndRelease;
          await act(async () => { await detect(); });
          await released;
          assert.equal(useViewerStore.getState().models.get('A')!.geometryResult!.meshes[1].positions.length, 0, 'setup: released');
          const { clashError, clashResult } = useViewerStore.getState();
          assert.equal(clashError, null);
          assert.equal(clashResult!.clashes.length, to === 'stacked' ? 1 : 0);
          await act(async () => { await detect(); });
          assert.equal(useViewerStore.getState().clashResult!.clashes.length, to === 'stacked' ? 1 : 0, 'and again from the stored copy');
        });
      }
    }
  }

  for (const [id, wall, ends] of [['A', 2, true], ['C', 502, false]] as const) {
    it(`#14840 clash.analyze ${ends ? 'ends when an element of its model gets its new shape' : 'goes on when an element of another model does'}`, async (t) => {
      const dispatch = await analyze(t);
      await act(async () => { addModel(); });
      useViewerStore.setState((s) => ({ models: new Map(s.models).set('C', { ...s.models.get('C')!, geometryResult: { ...s.models.get('C')!.geometryResult!, meshes: [box(501), box(502)] } }) }));
      let reads = 0;
      midRun = () => { if (!reads++) reshape(id, wall); };
      const out = await dispatch();
      assert.equal(reads, 1, 'one read');
      assert.equal(out!.isError, ends, out!.text);
    });
  }

  for (const { what, worker, detect } of RUNS) {
    // A main-thread run reads the models it started with, so one that is only added does not disturb it.
    for (const [change, apply] of [['moved', moveModel], ['edited', edit], ...(worker ? [['added', addModel] as const] : [])] as const) {
      it(`#14803 ${what} says that the models changed when one is ${change} while a stored one is read`, async () => {
        await mount(worker !== null, true);
        if (worker) restoreWorker = installClashWorker(() => {});
        const seq = useViewerStore.getState().clashRunSeq;
        let changes = 0;
        midRun = () => { if (!changes++) apply(); };
        await act(async () => { await detect(); });
        const state = useViewerStore.getState();
        assert.equal(changes, 1, 'the changed models are not read');
        assert.match(state.clashError ?? '', MODELS_CHANGED);
        assert.equal(state.clashErrorKind, 'unavailable');
        assert.equal(state.clashRunSeq, seq, 'nothing is published');
        assert.equal(state.clashRunning, false);
      });
    }
  }

  for (const { what, worker, detect } of RUNS) {
    it(`#14803 ${what} names the model that could not be read, also when another one is replaced meanwhile`, async (t) => {
      t.mock.method(console, 'error', () => {});
      await mount(worker !== null, true);
      if (worker) restoreWorker = installClashWorker(() => {});
      const replace = await replaceModel();
      const fail = (change: () => void) => async () => {
        let failed = false;
        midRun = () => { midRun = () => {}; failed = true; change(); throw new Error('disk'); };
        await act(async () => { await detect(); });
        assert.ok(failed, 'setup: the read failed');
        assert.equal(useViewerStore.getState().clashRunning, false);
        return useViewerStore.getState().clashError;
      };
      assert.match(await fail(replace)() ?? '', /“B\.ifc” could not be read/);
      // The new B was never tried: nothing is known about it.
      const store = await parse(BODY.slice(0, 1));
      setOpfsAnalysisBacking(store, { flatEvidence: [], readMeshes: async () => { midRun(); return []; } });
      const replaceB = () => useViewerStore.setState((s) => ({ models: new Map(s.models).set('B', { ...s.models.get('B')!, ifcDataStore: store }) }));
      assert.match(await fail(replaceB)() ?? '', MODELS_CHANGED);
      assert.equal(await fail(() => flushSync(() => useViewerStore.getState().clearAllModels()))(), null, 'nothing to say once all are closed');
    });
  }

  it('#14803 an unrelated change in the store does not compare the storeys again', async (t) => {
    const dispatch = await analyze(t);
    let compared = 0;
    const count = (offsets: Map<number, number>) => {
      const entries = offsets[Symbol.iterator].bind(offsets);
      return Object.defineProperty(offsets, Symbol.iterator, { value: () => { compared++; return entries(); } });
    };
    await act(async () => { useViewerStore.setState((s) => ({
      appliedEntityLevelOffsets: new Map([...s.appliedEntityLevelOffsets].map(([id, entry]) => [id, { ...entry, offsets: count(new Map(entry.offsets)) }] as const)),
    })); });
    let first = 0, later = 0;
    midRun = () => {
      midRun = () => {};
      const again = new Map([...useViewerStore.getState().appliedEntityLevelOffsets].map(([id, entry]) => [id, { ...entry, offsets: count(new Map(entry.offsets)) }] as const));
      compared = 0;
      useViewerStore.setState({ appliedEntityLevelOffsets: again });
      first = compared;
      for (let i = 0; i < 5; i++) useViewerStore.setState({ clashProgress: { phase: 'narrow', rule: '', done: i, total: 5 } });
      later = compared - first;
    };
    const out = await dispatch();
    assert.equal(out!.isError, false, out!.text);
    assert.ok(first > 0, 'setup: the new Map is compared once');
    assert.equal(later, 0);
  });
});
