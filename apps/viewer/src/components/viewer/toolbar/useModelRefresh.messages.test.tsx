/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14904: Refresh says a model was reloaded only if it is open afterwards. Real files through the real loader. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render, waitFor } from '@/test/render.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { useViewerStore, type FederatedModel } from '@/store';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { startWorkflowRun, type WorkflowRun } from '@/lib/flow/run-session';
import { useFileCommands, type FileCommands } from './useFileCommands.js';

let commands: FileCommands | null = null;
let openFile!: ReturnType<typeof useIfcLoader>['loadFile'];
function Host() {
  openFile = useIfcLoader().loadFile;
  commands = useFileCommands();
  return <>{commands.fileInputs}</>;
}

const state = () => useViewerStore.getState();
const open = () => [...state().models.values()].map(({ name, loadState }) => `${name}${loadState === 'error' ? ' (failed)' : ''}`);
const messages = () => getToasts().map(({ message }) => message);
const glb = (name: string, expressId = 1) => new File([buildTriangleGlb(expressId)], name, { type: 'model/gltf-binary' });
const webPage = (name: string) => new File(['<!DOCTYPE html><html><body>Not found</body></html>'], name);
/** Starts like a GLB, so it is let in, and then has nothing that can be read. */
const damaged = (name: string) => new File([buildTriangleGlb(1).slice(0, 40)], name);

/** The files as they are on disk now, each one the open model of that name. */
function onDisk(...files: File[]): void {
  const models = files.map((file, index) => {
    const id = file.name.replace('.glb', '');
    const sourceHandle = { kind: 'file', name: file.name, getFile: async () => file };
    return [id, { id, name: file.name, loadedAt: index + 1, visible: true, collapsed: false, idOffset: index * 1000, maxExpressId: 100, sourceHandle } as unknown as FederatedModel] as const;
  });
  useViewerStore.setState({ models: new Map(models), activeModelId: models[0][0] });
  render(<Host />);
}
const refresh = () => act(async () => { await commands!.handleRefresh(); });

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  state().resetViewerState();
  state().clearAllModels();
  useViewerStore.setState({ error: null });
});

describe('Refresh of one model (#14904)', () => {
  it('says so when the model was reloaded', async () => {
    onDisk(glb('a.glb'));
    await refresh();
    assert.deepEqual(open(), ['a.glb']);
    assert.equal(state().models.has('a'), false, 'it is the model read again, not the old one');
    assert.deepEqual(messages(), ['Refreshed "a.glb"']);
  });

  it('a file that is a web page now leaves the old model open, with the error and without a success message', async () => {
    onDisk(webPage('a.glb'));
    await refresh();
    assert.deepEqual([...state().models.keys()], ['a'], 'the old model');
    assert.ok(state().error, 'the error card says why');
    assert.deepEqual(messages(), []);
  });

  /** A file whose load waits, once it has begun, until it may go on. */
  function held() {
    let reading!: () => void, goOn!: () => void;
    const started = new Promise<void>((done) => { reading = done; }), gate = new Promise<void>((done) => { goOn = done; });
    const fresh = glb('a.glb'), slice = fresh.slice.bind(fresh);
    fresh.slice = (...range) => {
      const part = slice(...range), read = part.arrayBuffer.bind(part);
      part.arrayBuffer = async () => { reading(); await gate; return read(); };
      return part;
    };
    return { fresh, started, goOn };
  }

  it('a workflow that starts meanwhile keeps the model it works on', async () => {
    const { fresh, started, goOn } = held();
    onDisk(fresh);
    let run: WorkflowRun | undefined;
    try {
      await act(async () => {
        const refreshed = commands!.handleRefresh();
        await started;
        run = startWorkflowRun();
        goOn();
        await refreshed;
      });
      assert.deepEqual([...state().models.keys()], ['a'], 'the old model');
      assert.match(state().error ?? '', /A workflow is running/);
      assert.deepEqual(messages(), []);
    } finally { run?.release(); }
  });

  it('another file that is opened meanwhile gets no message about the first', async () => {
    const { fresh, started, goOn } = held();
    onDisk(fresh);
    await act(async () => {
      const refreshed = commands!.handleRefresh();
      await started;
      await openFile(glb('b.glb', 2));
      goOn();
      await refreshed;
    });
    assert.deepEqual(open(), ['b.glb']);
    assert.deepEqual(messages(), []);
  });

  it('nor does one that is opened when the old model is already closed', async () => {
    onDisk(glb('a.glb'));
    let opened: Promise<unknown> | undefined;
    const stop = useViewerStore.subscribe(({ models }) => {
      if (!models.has('a') && models.size === 1) { stop(); opened = openFile(glb('b.glb', 2)); }
    });
    await refresh();
    stop();
    assert.ok(opened, 'the other file was opened during the refresh');
    await act(async () => { await opened; });
    assert.deepEqual(open(), ['b.glb']);
    assert.deepEqual(messages(), []);
  });

  it('names a failed reload and restores the height reference and tags on Retry (#14679)', async (context) => {
    const file = damaged('a.glb');
    onDisk(file);
    const tag = state().createModelTag('Survey');
    assert.ok(tag);
    context.after(() => state().deleteModelTag(tag));
    act(() => {
      state().setCesiumSourceModelId('a');
      state().setCesiumHeightsAreEllipsoidal(true);
      state().assignModelTags(['a'], [tag]);
    });
    await refresh();
    assert.equal(state().models.has('a'), false, 'the old model is closed');
    assert.deepEqual(messages(), ['Could not load again: "a.glb". Retry, or open the files again.']);

    const whole = glb('a.glb');
    for (const read of ['slice', 'arrayBuffer', 'stream'] as const) Object.defineProperty(file, read, { value: whole[read].bind(whole) });
    Object.defineProperty(file, 'size', { value: whole.size });
    const retry = state().lastLoadRetry;
    assert.ok(retry, 'the error card offers Retry');
    act(() => retry());
    await waitFor(() => !state().loading && open().join() === 'a.glb', 'Retry loads the file');
    assert.equal(state().error, null);
    const [reloadedId] = state().models.keys();
    assert.ok(reloadedId && reloadedId !== 'a');
    assert.deepEqual(state().cesiumEllipsoidalModelIds, new Set([reloadedId]), 'Retry restores the ellipsoidal mark on the new model');
    assert.deepEqual([...state().modelTagAssignments], [[reloadedId, new Set([tag])]], 'Retry restores the model tags');
  });
});

describe('Refresh of several models (#14904)', () => {
  it('counts only the ones that came back, and names the other', async () => {
    onDisk(glb('a.glb'), webPage('b.glb'), glb('c.glb', 3));
    await refresh();
    assert.deepEqual(open().filter((name) => !name.includes('failed')), ['a.glb', 'c.glb']);
    assert.deepEqual(messages().sort(), ['Could not load again: "b.glb". Retry, or open the files again.', 'Refreshed 2 models']);
  });

  it('does not count one that was closed again before the end', async () => {
    onDisk(glb('a.glb'), glb('b.glb', 2));
    const stop = useViewerStore.subscribe(({ models, loadingFileName }) => {
      if (loadingFileName === 'b.glb' && models.has('a')) { stop(); state().removeModel('a'); }
    });
    await refresh();
    assert.deepEqual(open(), ['b.glb']);
    assert.deepEqual(messages(), ['Refreshed 1 model']);
  });
});
