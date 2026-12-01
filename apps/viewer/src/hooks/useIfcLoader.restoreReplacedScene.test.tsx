/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12218: a primary file that fails after the viewer reset no longer leaves an
 * empty viewer: the load reopens the scene it replaced (ingest/primaryReplacement.ts).
 * Each case opens real models through the mounted `useIfcLoader().loadFile`,
 * then a primary file that fails after the reset, a different failure class
 * each, and checks the open scene is back while the error card still says why.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { zipSync } from 'fflate';
import { useViewerStore } from '@/store';
import { chooseGeometryKernel } from '@/store/geometryKernel';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useIfcLoader } from './useIfcLoader.js';
import { isModelLoadPending } from './modelLoadCanceller.js';
import { getReportPrompt } from '@/lib/error-reports/context';

/** The restore runs after the failed load settles: wait until no load is in flight. */
async function settled() {
  for (let quiet = 0, i = 0; quiet < 3 && i < 200; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    quiet = isModelLoadPending() ? 0 : quiet + 1;
  }
}

let loader: ReturnType<typeof useIfcLoader> | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function Probe() { loader = useIfcLoader(); return null; }

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Probe />); });
});

afterEach(async () => {
  chooseGeometryKernel('exact');
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  host?.remove();
  host = null;
  useViewerStore.getState().clearAllModels();
});

let openedAt = 0;
let openedGeometry: unknown;
const TAG = { sourceId: 'library-source', revision: 'r1' } as unknown as Parameters<ReturnType<typeof useViewerStore.getState>['setSourceTag']>[1];

let openFile: File;

/** A renamed, collapsed primary GLB and a hidden federated GLB, both loaded through the loader. */
async function openScene() {
  openFile = new File([buildTriangleGlb(7)], 'open.glb');
  await act(async () => loader!.loadFile(openFile, { kind: 'primary', modelId: 'open' }));
  useViewerStore.getState().setModelName('open', 'Renamed');
  useViewerStore.getState().setModelCollapsed('open', true);
  await act(async () => loader!.loadFile(new File([buildTriangleGlb(9)], 'added.glb'), { kind: 'federated', modelId: 'added', name: 'Added', visible: false, collapsed: true }));
  useViewerStore.getState().setSourceTag('open', TAG);
  const models = useViewerStore.getState().models;
  // A federated model is registered whole, with no load state.
  assert.deepEqual([...models.values()].map((m) => [m.id, m.loadState ?? 'complete']), [['open', 'complete'], ['added', 'complete']]);
  openedAt = models.get('open')!.loadedAt;
  openedGeometry = models.get('open')!.geometryResult;
  await new Promise((resolve) => setTimeout(resolve, 2)); // a reopen would otherwise get a later loadedAt
}

async function replaceWith(file: File) {
  await act(async () => loader!.loadFile(file, { kind: 'primary', modelId: 'replacement' }));
  await settled();
  return useViewerStore.getState();
}

function assertSceneBack(reason: RegExp) {
  const state = useViewerStore.getState();
  const models = [...state.models.values()];
  assert.deepEqual(models.map((m) => [m.id, m.name, m.loadState ?? 'complete', m.visible]),
    [['open', 'Renamed', 'complete', true], ['added', 'Added', 'complete', false]], 'the replaced scene is open again, as it was');
  assert.equal(state.models.get('open')!.collapsed, true, 'the primary keeps its collapsed state');
  assert.equal(state.activeModelId, 'open');
  assert.equal(state.models.get('added')!.collapsed, true, 'a collapsed model stays collapsed');
  assert.deepEqual(state.sourceTags.get('open'), TAG, 'its source tag comes back, so revision checks still see it');
  assert.notEqual(state.models.get('open')!.geometryResult, openedGeometry, 'reopened after the reset, not left untouched by an earlier refusal');
  assert.equal(state.models.get('open')!.loadedAt, openedAt, 'with its original loadedAt, which anchor selection orders by');
  assert.match(state.error ?? '', reason, 'the error card still says why the new file did not load');
  assert.equal(state.loading, false);
}

// The point-cloud path fails after the reset (this renderer has no point-cloud backend).
it('a PLY that fails to decode reopens the scene it replaced', async () => {
  await openScene();
  await replaceWith(new File(['ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0\n'], 'broken.ply'));
  assertSceneBack(/broken\.ply|Renderer/);
});

// The retained kernel decides on the file name before the reset, and refuses the
// content (IFCX JSON in a .ifc) only after reading it.
it('a retained-kernel refusal after the file is read reopens the scene it replaced', async () => {
  await openScene();
  chooseGeometryKernel('retained');
  await replaceWith(new File([JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data: [] })], 'layer.ifc'));
  assertSceneBack(/./);
});

/** A real .ifcZIP whose central directory declares its model `declared` bytes long. */
function understatedArchive(declared: number): File {
  const step = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n"
    + "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);\n".repeat(200) + 'ENDSEC;\nEND-ISO-10303-21;\n';
  const zip = zipSync({ 'model.ifc': new TextEncoder().encode(step) });
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let at = zip.byteLength - 46; at >= 0; at--) {
    if (view.getUint32(at, true) === 0x02014b50) { view.setUint32(at + 24, declared, true); break; }
  }
  return new File([zip as BlobPart], 'model.ifczip');
}

// The preflight admits the archive on its declared size; unwrapping finds the
// model larger than that and refuses it, after the reset.
it('an .ifcZIP refused on size when it is unwrapped reopens the scene it replaced', async () => {
  await openScene();
  await replaceWith(understatedArchive(64));
  assertSceneBack(/\.ifcZIP|archive/i);
});

// The archive passes the preflight (small, no inspectable model) and is refused when unwrapped.
it('an .ifcZIP with no model reopens the scene it replaced', async () => {
  await openScene();
  await replaceWith(new File([zipSync({ 'readme.txt': new TextEncoder().encode('no model in here') }) as BlobPart], 'model.ifczip'));
  assertSceneBack(/./);
});

it('a replacement the user cancels is not reopened: Cancel keeps the empty viewer', async () => {
  await openScene();
  // Hold the replacement's whole-file read, so it is cancellable after the reset.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const file = new File([buildTriangleGlb(11)], 'slow.glb');
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { await held; return read(); };
  const load = loader!.loadFile(file, { kind: 'primary', modelId: 'replacement' });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.ok(useViewerStore.getState().models.has('replacement'), 'the replacement reset the viewer');
  await act(async () => { useViewerStore.getState().activeLoadCanceller?.(); release(); await load; });
  await settled();
  assert.equal([...useViewerStore.getState().models.values()].some((m) => m.id === 'open' || m.id === 'added'), false);
});

it('a primary row the user removed while it loaded is not answered with a reopen', async () => {
  await openScene();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  // A GLB header over garbage: its whole-file read (after the reset) is held, then it fails to parse.
  const bad = buildTriangleGlb(11);
  bad.fill(0xff, 20);
  const file = new File([bad], 'broken.glb');
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => { await held; return read(); };
  const load = loader!.loadFile(file, { kind: 'primary', modelId: 'replacement' });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.ok(useViewerStore.getState().models.has('replacement'), 'the replacement reset the viewer');
  await act(async () => { useViewerStore.getState().removeModel('replacement'); release(); await load; });
  await settled();
  assert.deepEqual([...useViewerStore.getState().models.keys()], []);
});

it('a load superseded by a newer one is not reopened', async () => {
  await openScene();
  const first = loader!.loadFile(new File([buildTriangleGlb(11)], 'newer.glb'), { kind: 'primary', modelId: 'newer' });
  const second = loader!.loadFile(new File([buildTriangleGlb(13)], 'newest.glb'), { kind: 'primary', modelId: 'newest' });
  await act(async () => { await Promise.all([first, second]); });
  await settled();
  assert.deepEqual([...useViewerStore.getState().models.keys()], ['newest'], 'the newest load owns the scene');
});

it('a newer load started while the scene is being reopened wins, and its scene stays clean', async () => {
  await openScene();
  // Hold the reopen of open.glb (its whole-file read), so the newer load starts mid-restore.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const read = openFile.arrayBuffer.bind(openFile);
  openFile.arrayBuffer = async () => { await held; return read(); };
  await act(async () => loader!.loadFile(new File(['ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0\n'], 'broken.ply'), { kind: 'primary', modelId: 'replacement' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.ok(useViewerStore.getState().models.has('open'), 'the reopen of the primary is under way');
  // The user opens another file meanwhile; then the held reopen read completes, stale.
  const newest = loader!.loadFile(new File([buildTriangleGlb(13)], 'newest.glb'), { kind: 'primary', modelId: 'newest' });
  await act(async () => { release(); await newest; });
  await settled();
  const state = useViewerStore.getState();
  assert.deepEqual([...state.models.keys()], ['newest'], 'no reopened model joins the newer scene');
  assert.doesNotMatch(state.error ?? '', /broken\.ply/, 'the old failure is not put back over the newer load');
});

it('when the replaced primary cannot be reopened, the restore stops and the original failure stays', async () => {
  await openScene();
  // The source changed on disk since it was opened: reading it now fails.
  const unreadable = () => Promise.reject(new DOMException('The file could not be read', 'NotReadableError'));
  openFile.arrayBuffer = unreadable;
  const slice = openFile.slice.bind(openFile);
  openFile.slice = (...args: Parameters<File['slice']>) => Object.assign(slice(...args), { arrayBuffer: unreadable });
  const broken = new File(['ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0\n'], 'broken.ply');
  await replaceWith(broken);
  const state = useViewerStore.getState();
  assert.equal(state.models.has('added'), false, 'no federated model is reopened without its primary');
  assert.match(state.error ?? '', /broken\.ply|Renderer/, 'the card keeps the failure the user caused, not the restore\'s');
  assert.equal(getReportPrompt()?.context.sourceFile, broken, 'and the report offer is for that failure, not the failed reopen');
});

it('the caller reads the failure right after the load resolves; the scene comes back after that', async () => {
  await openScene();
  await act(async () => loader!.loadFile(new File(['ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0\n'], 'broken.ply'), { kind: 'primary', modelId: 'replacement' }));
  assert.match(useViewerStore.getState().error ?? '', /broken\.ply|Renderer/, 'as `await loadFile` returns, the failure is on the store');
  await settled();
  assertSceneBack(/broken\.ply|Renderer/);
});

it('Cancel while the replaced scene is reopening stops the restore and does not bring the old card back', async () => {
  await openScene();
  // Hold the reopen of open.glb (its whole-file read) so it is cancellable.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const read = openFile.arrayBuffer.bind(openFile);
  openFile.arrayBuffer = async () => { await held; return read(); };
  await act(async () => loader!.loadFile(new File(['ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0\n'], 'broken.ply'), { kind: 'primary', modelId: 'replacement' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.ok(useViewerStore.getState().models.has('open'), 'the reopen of the primary is under way');
  await act(async () => { useViewerStore.getState().activeLoadCanceller?.(); release(); });
  await settled();
  const state = useViewerStore.getState();
  assert.equal(state.models.has('added'), false, 'no further model is reopened after Cancel');
  assert.doesNotMatch(state.error ?? '', /broken\.ply|Renderer/, 'the old failure card is not put back over the cancel');
});

/** Open the scene, then fail a primary while a federated add that joined it is held mid-load. */
async function failWithJoinedAdd(joinedBytes: Uint8Array) {
  await openScene();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const joined = new File([joinedBytes as BlobPart], 'joined.glb');
  const read = joined.arrayBuffer.bind(joined);
  joined.arrayBuffer = async () => { await held; return read(); };
  const primary = loader!.loadFile(new File(['ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0\n'], 'broken.ply'), { kind: 'primary', modelId: 'replacement' });
  const add = loader!.loadFile(joined, { kind: 'federated', modelId: 'joined' });
  await act(async () => { await primary; await new Promise((resolve) => setTimeout(resolve, 150)); });
  assert.equal(useViewerStore.getState().models.has('open'), false, 'the restore waits while the joined add is loading');
  await act(async () => { release(); await add; });
  await settled();
}

it('a joined federated add that fails too lets the replaced scene come back, showing its own failure (#12218)', async () => {
  const bad = buildTriangleGlb(15);
  bad.fill(0xff, 20);
  await failWithJoinedAdd(bad);
  assertSceneBack(/GLB parsing failed/); // the add's failure, the latest one, not broken.ply's
});

it('a joined federated add that loads is the scene now: nothing is reopened (#12218)', async () => {
  await failWithJoinedAdd(buildTriangleGlb(15));
  const state = useViewerStore.getState();
  assert.deepEqual([...state.models.keys()], ['joined']);
  assert.equal(state.models.get('joined')!.loadState ?? 'complete', 'complete');
});
