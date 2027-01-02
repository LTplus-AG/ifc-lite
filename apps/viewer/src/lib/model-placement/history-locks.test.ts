/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, test } from 'node:test';
import { act, createElement } from 'react';
import { ChangesPanel } from '@/components/viewer/ChangesPanel';
import { TitleActions } from '@/components/viewer/ribbon/TitleActions';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { cleanup, click, render, settle } from '@/test/render';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser } from '@ifc-lite/parser';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { startWorkflowRun } from '@/lib/flow/run-session';
import { fixtureModel } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { beginLayerPublish } from '@/store/mutation-permission';
import { placementFor } from './state';
import { replayWorkspaceHistory } from './history';

const initial = useViewerStore.getState();
afterEach(() => {
  cleanup();
  for (const toast of getToasts()) dismiss(toast.id);
  useViewerStore.setState(initial);
});

async function duringWorkflowRead(operation: () => Promise<void>) {
  const run = startWorkflowRun();
  try {
    await run.withModelRead(operation);
  } finally {
    run.release();
  }
}

async function duringLayerPublish(operation: () => Promise<void>) {
  const release = beginLayerPublish();
  try {
    await operation();
  } finally {
    release();
  }
}

for (const [lock, whileLocked, message] of [
  ['workflow capture', duringWorkflowRead, 'Wait for the workflow check or PDF capture to finish, or cancel the workflow'],
  ['layer publish', duringLayerPublish, 'Wait for the layer to finish publishing'],
] as const) {
  test(`#12412 viewer history waits during ${lock}`, async () => {
    const source = await readFile(new URL('../../../public/samples/hello-wall.ifc', import.meta.url));
    const data = await new IfcParser().parseColumnar(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
    const wall = [...data.entityIndex.byId].find(([, entity]) => entity.type === 'IFCWALL')?.[0];
    assert.ok(wall, 'the Bonsai sample contains an IfcWall');
    const view = createModelMutationView(data, 'A');
    const model = {
      ...fixtureModel('A'), ifcDataStore: data, schemaVersion: 'IFC4' as const,
      maxExpressId: Math.max(...data.entityIndex.byId.keys()),
    };
    useViewerStore.setState({
      models: new Map([['A', model]]), activeModelId: 'A',
      mutationViews: new Map([['A', view]]), editEnabled: true,
    });
    await settle();
    const state = useViewerStore.getState;
    const value = () => state().getMutationView('A')?.getPropertyValue(wall, 'Pset_Test', 'Status');
    const ribbon = render(createElement(TitleActions, { canShare: false, openShareDialog: () => {} }));
    const changes = render(createElement(ChangesPanel));
    act(() => {
      assert.ok(state().setProperty('A', wall, 'Pset_Test', 'Status', 'draft', PropertyValueType.Label));
    });
    await settle();
    assert.equal(value(), 'draft', 'the pending edit is visible before the lock starts');
    const undo = ribbon.querySelector<HTMLButtonElement>('[aria-label="Undo"]');
    const redo = ribbon.querySelector<HTMLButtonElement>('[aria-label="Redo"]');
    const revert = [...changes.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Revert');
    assert.ok(undo && redo && revert);
    assert.equal(undo.disabled, false);

    async function checkWhileLocked(check: () => void) {
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      let locked!: Promise<void>;
      act(() => { locked = whileLocked(() => hold); });
      try {
        check();
      } finally {
        await act(async () => { release(); await locked; });
      }
    }

    await checkWhileLocked(() => {
      act(() => replayWorkspaceHistory(state(), 'undo'));
      assert.equal(value(), 'draft', 'workspace undo preserves the captured edit');
      assert.equal(undo.getAttribute('aria-disabled'), 'true');
      assert.equal(getToasts().at(-1)?.message, message);
      act(() => state().undo('A'));
      assert.equal(value(), 'draft', 'direct undo preserves the captured edit');
      click(revert);
      assert.equal(changes.querySelector('[role="alert"]')?.textContent, message);
      assert.equal(value(), 'draft', 'Revert preserves the captured edit');
    });

    assert.equal(undo.getAttribute('aria-disabled'), null);
    click(revert);
    assert.equal(value(), null, 'Revert works after the lock releases');
    await settle();
    assert.equal(redo.disabled, false);

    await checkWhileLocked(() => {
      act(() => state().redo('A'));
      assert.equal(value(), null, 'direct redo waits for the lock');
      assert.equal(redo.getAttribute('aria-disabled'), 'true');
      act(() => replayWorkspaceHistory(state(), 'redo'));
      assert.equal(value(), null, 'workspace redo waits for the lock');
    });

    assert.equal(redo.getAttribute('aria-disabled'), null);
    click(redo);
    assert.equal(value(), 'draft', 'Ribbon Redo works after the lock releases');
    await settle();
    click(undo);
    assert.equal(value(), null, 'Ribbon Undo works after the lock releases');
    await settle();
    click(redo);
    assert.equal(value(), 'draft');

    act(() => {
      state().openReposition(['A']);
      state().previewModelTranslation([2, 0, 0]);
      state().applyModelTranslation();
    });
    const translation = () => placementFor(state().modelPlacement, 'A').translation;
    await checkWhileLocked(() => {
      act(() => {
        replayWorkspaceHistory(state(), 'undo');
        state().undoModelTranslation();
      });
      assert.deepEqual(translation(), [2, 0, 0], 'the captured placement is preserved');
    });
    act(() => replayWorkspaceHistory(state(), 'undo'));
    assert.deepEqual(translation(), [0, 0, 0]);

    await checkWhileLocked(() => {
      act(() => {
        state().redoModelTranslation();
        replayWorkspaceHistory(state(), 'redo');
      });
      assert.deepEqual(translation(), [0, 0, 0], 'placement redo waits for the lock');
    });
    act(() => replayWorkspaceHistory(state(), 'redo'));
    assert.deepEqual(translation(), [2, 0, 0]);
  });
}
