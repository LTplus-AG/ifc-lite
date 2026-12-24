/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { EntityBlockIndex } from '@/lib/unbounded/entity-block-index';
import { UnboundedDataStore } from '@/lib/unbounded/unbounded-data-store';
import { buildSpatialHierarchyFacade } from '@/lib/unbounded/unbounded-spatial-tree';
import type { FederatedModel } from '@/store';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { GanttPanel } from './GanttPanel.js';

const original = useViewerStore.getState();
const TASK = 21;
const WALL = 30;

afterEach(() => {
  cleanup();
  useViewerStore.setState(original, true);
});

async function scheduledModel(id: string, taskName: string): Promise<FederatedModel> {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);
#20=IFCTASKTIME($,$,$,.WORKTIME.,'P3D','2024-01-01T08:00:00','2024-01-04T08:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$);
#21=IFCTASK('0GUID00000000000000021',$,'${taskName}',$,$,'T1',$,$,$,.F.,$,#20,.CONSTRUCTION.);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',$,'Plan',$,$,$,'2024-01-01T00:00:00',$,$,$,$,'2024-01-01T00:00:00',$,.PLANNED.);
#23=IFCRELASSIGNSTOCONTROL('0GUID00000000000000023',$,$,$,(#21),$,#22);
#30=IFCWALL('0GUID00000000000000030',$,'Wall',$,$,$,$,$,$);
#31=IFCRELASSIGNSTOPROCESS('0GUID00000000000000031',$,$,$,(#30),$,#21,$);
ENDSEC;
END-ISO-10303-21;`;
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);
  return { ...fixtureModel(id), ifcDataStore };
}

const taskNames = () => useViewerStore.getState().scheduleData?.tasks.map((task) => task.name);

/** Open the panel on `models`, then put the user mid-playback with a selection and a collapsed tree. */
function openMidPlayback(...models: FederatedModel[]) {
  useViewerStore.setState({ ...fixtureModels(...models), ifcDataStore: models[0].ifcDataStore });
  for (const model of models) {
    const { ifcDataStore } = model;
    assert.ok(ifcDataStore);
    useViewerStore.getState().registerMutationView(model.id, new MutablePropertyView(ifcDataStore.properties, model.id));
  }
  render(<GanttPanel />);
  const state = useViewerStore.getState();
  const start = state.scheduleRange?.start;
  assert.ok(start, 'the file schedule is published');
  const playbackTime = start + 3_600_000;
  act(() => {
    state.setSelectedTaskGlobalIds(['0GUID00000000000000021']);
    state.collapseAllTasks();
    useViewerStore.setState({ playbackTime });
  });
  return playbackTime;
}

describe('GanttPanel schedule publishing', () => {
  it('keeps playback, selection and collapsed rows when an unrelated property is edited', async () => {
    const playbackTime = openMidPlayback(await scheduledModel('a', 'Pour'));
    const before = useViewerStore.getState().mutationVersion;
    act(() => { useViewerStore.getState().setProperty('a', WALL, 'Pset_Test', 'Note', 'x'); });
    await settle();

    const state = useViewerStore.getState();
    assert.notEqual(state.mutationVersion, before, 'the edit was recorded');
    assert.equal(state.playbackTime, playbackTime, 'playback stays where it was');
    assert.deepEqual([...state.selectedTaskGlobalIds], ['0GUID00000000000000021']);
    assert.equal(state.expandedTaskGlobalIds.size, 0);
  });

  it('publishes a task renamed in the model', async () => {
    openMidPlayback(await scheduledModel('a', 'Pour'));
    act(() => { useViewerStore.getState().setAttribute('a', TASK, 'Name', 'Cast'); });
    await settle();
    assert.deepEqual(taskNames(), ['Cast']);
  });

  it('publishes the schedule of the model made active, even when both files hold the same one', async () => {
    const a = await scheduledModel('a', 'Pour');
    const b = await scheduledModel('b', 'Pour');
    openMidPlayback(a, b);
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'a');
    act(() => useViewerStore.setState({ activeModelId: 'b', ifcDataStore: b.ifcDataStore }));
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'b');
    assert.equal(useViewerStore.getState().selectedTaskGlobalIds.size, 0, 'the other model starts fresh');
  });

  for (const kind of ['refresh', 'realign'] as const) {
    it(`leaves unsaved schedule edits alone while the models are loaded again (${kind})`, async () => {
      const a = await scheduledModel('a', 'Excavate'), b = await scheduledModel('b', 'Pour');
      openMidPlayback(b, a);
      act(() => { useViewerStore.getState().updateTask('0GUID00000000000000021', { name: 'Cast' }); });
      const show = async (...models: FederatedModel[]) => {
        act(() => useViewerStore.setState(models.length > 0
          ? { ...fixtureModels(...models), ifcDataStore: models[0].ifcDataStore } : { models: new Map(), activeModelId: null, ifcDataStore: null }));
        await settle();
      };
      const lease = startWorkflowRun(kind);
      try {
        await show();
        assert.deepEqual(taskNames(), ['Cast'], 'no model is open');
        await show(a);
        assert.deepEqual(taskNames(), ['Cast'], 'only the other model is open');
      } finally { lease.release(); }
      await show(a, b);
      assert.deepEqual(taskNames(), ['Cast'], 'its model is open again (#14946)');
      await show(a);
      assert.deepEqual(taskNames(), ['Excavate'], 'and as before once its model is closed');
    });
  }

  it('publishes the schedule of another opened file, and clears it for a file without one', async () => {
    openMidPlayback(await scheduledModel('a', 'Pour'));
    const next = await scheduledModel('next', 'Excavate');
    act(() => useViewerStore.setState({ ...fixtureModels(next), ifcDataStore: next.ifcDataStore }));
    assert.deepEqual(taskNames(), ['Excavate']);
    assert.equal(useViewerStore.getState().scheduleSourceModelId, 'next');
    const plain = fixtureModel('plain');
    act(() => useViewerStore.setState({ ...fixtureModels(plain), ifcDataStore: plain.ifcDataStore }));
    assert.equal(useViewerStore.getState().scheduleData, null);
  });
});

/** The panel's text and its toolbar button for generating, on a streamed or a normal model with a storey. */
function openOn(model: FederatedModel) {
  useViewerStore.setState({ ...fixtureModels(model), ifcDataStore: model.ifcDataStore });
  const ui = render(<GanttPanel />);
  const generate = ui.querySelector<HTMLButtonElement>('button[aria-label="Generate construction schedule"]');
  assert.ok(generate);
  return { ui, text: [...ui.querySelectorAll('h3, p')].map((node) => node.textContent).join(' '), generate };
}

describe('GanttPanel on a streamed model (#14751)', () => {
  it('says the schedule was not read instead of claiming there is none, and does not offer to generate one', () => {
    const store = new UnboundedDataStore(new Blob(['x']), new EntityBlockIndex(64), {
      lookupGuid: async () => [], lookupEntityRels: async () => ({ psetIds: [], typeIds: [] }),
    });
    store.setSpatialHierarchy(buildSpatialHierarchyFacade({ nodes: [
      { expressId: 1, kind: 1, elevation: NaN, name: 'Project', parentId: 0, containedCount: 0 },
      { expressId: 4, kind: 4, elevation: 0, name: 'Ground', parentId: 1, containedCount: 12 },
    ] }, 1));
    const { text, generate } = openOn({ ...fixtureModel('large'), ifcDataStore: store, isUnboundedStreaming: true });
    assert.doesNotMatch(text, /No schedule found|doesn't define/);
    assert.match(text, /Schedule not read.*streaming mode.*may contain IfcTask records/);
    assert.equal(generate.disabled, true);
    assert.match(generate.textContent ?? '', /Generating a schedule from this model is not available/);
  });

  it('does not offer to import a schedule that no export could save (#14809)', async () => {
    const csv = (name: string) => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      assert.ok(input);
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['Name,Start,Finish\nPour,2026-01-05,2026-01-09\n'], name)] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const importButton = (ui: HTMLElement) => ui.querySelector<HTMLButtonElement>('button[aria-label="Import schedule from file"]');
    const streamed = openOn({ ...fixtureModel('large'), isUnboundedStreaming: true });
    assert.equal(importButton(streamed.ui)?.disabled, true);
    assert.match(importButton(streamed.ui)?.textContent ?? '', /could not be saved into the file/);
    assert.equal([...streamed.ui.querySelectorAll('button')].filter((node) => /import/i.test(node.textContent ?? '')).length, 1);
    useViewerStore.setState({ dirtyModels: new Set() });
    csv('streamed.csv');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    assert.equal(useViewerStore.getState().scheduleData, null);
    assert.equal(useViewerStore.getState().dirtyModels.size, 0);
    cleanup();

    const plain = openOn(fixtureModel('plain'));
    assert.equal(importButton(plain.ui)?.disabled, false);
    csv('plain.csv');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    assert.equal(useViewerStore.getState().scheduleData?.tasks.length, 1);
    assert.deepEqual([...useViewerStore.getState().dirtyModels], ['plain']);
  });

  it('still says a normal model without tasks has no schedule', () => {
    const { text } = openOn(fixtureModel('plain'));
    assert.match(text, /No schedule found/);
    assert.doesNotMatch(text, /streaming/);
  });
});
