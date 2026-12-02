/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Export dialogs that repair their selected model id when the model list changes.
 * #12305: the repair ran in an effect, so removing the selected model committed
 * once with a stale id first. Each test removes the selected model while the
 * dialog is open and asserts the first commit already shows a remaining model.
 *
 * The model select only renders with more than one model, so three are seeded
 * and the first is removed; the select trigger then names the selected one.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import { cleanup, click, renderCommits, advance } from '@/test/render.js';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { CityJsonExportDialog } from './CityJsonExportDialog.js';
import { KmzExportDialog } from './KmzExportDialog.js';
import { RhinoExportDialog } from './RhinoExportDialog.js';
import { UsdExportDialog } from './UsdExportDialog.js';
import { EnergyModelExportDialog } from './EnergyModelExportDialog.js';

const originalState = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
});

/** A cheap model that passes every dialog's filter: STEP source, a store, and geometry. */
function model(name: string): FederatedModel {
  const base = fixtureModel(name);
  return {
    ...base,
    ifcDataStore: { ...base.ifcDataStore, source: new Uint8Array(0) },
    sourceFile: new File(['ISO-10303-21;'], `${name}.ifc`),
    geometryResult: { meshes: [] },
    schemaVersion: 'IFC4',
  } as unknown as FederatedModel;
}

const trigger = (container: HTMLElement) => container.querySelector('button');
const selectText = () => document.querySelector('[role="combobox"]')?.textContent;

async function removesSelectedModel(dialog: ReactElement) {
  const [first, second, third] = [model('alpha'), model('bravo'), model('charlie')];
  useViewerStore.setState(fixtureModels(first, second, third));
  const ui = renderCommits(dialog, selectText);
  click(trigger(ui.container)!);
  await advance(1);
  assert.equal(selectText(), 'alpha');
  return ui.during(() => useViewerStore.setState(fixtureModels(second, third)));
}

it('#12305 CityJsonExportDialog shows the remaining model on the first commit after the selected one is removed', async () => {
  assert.equal((await removesSelectedModel(<CityJsonExportDialog surface="ribbon" />))[0], 'bravo');
});

it('#12305 KmzExportDialog shows the remaining model on the first commit after the selected one is removed', async () => {
  assert.equal((await removesSelectedModel(<KmzExportDialog surface="ribbon" />))[0], 'bravo');
});

it('#12305 RhinoExportDialog shows the remaining model on the first commit after the selected one is removed', async () => {
  assert.equal((await removesSelectedModel(<RhinoExportDialog surface="ribbon" />))[0], 'bravo');
});

it('#12305 UsdExportDialog shows the remaining model on the first commit after the selected one is removed', async () => {
  assert.equal((await removesSelectedModel(<UsdExportDialog surface="ribbon" />))[0], 'bravo');
});

it('#12305 EnergyModelExportDialog shows the remaining model on the first commit after the selected one is removed', async () => {
  assert.equal((await removesSelectedModel(<EnergyModelExportDialog surface="ribbon" />))[0], 'bravo');
});
