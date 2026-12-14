/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral tests for ExportDialog option calculations and export workflows:
 * - Schema conversion upgrade/downgrade banner updates across schema selections
 * - Pending modification count and Changes-only JSON delta export
 * - Single-model IFC4 STEP export download and success summary
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry.js';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, settle, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { ExportDialog } from './ExportDialog.js';

const IFC4_SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('tower.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'Tower Project',$,$,$,$,$,$);
#2=IFCWALL('0Wall00000000000000001',$,'Wall-1',$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`;

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  useViewerStore.setState(initialState);
});

async function parseIfc4Fixture(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(IFC4_SOURCE);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function shellText(): string {
  return document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
}

function openExportDialog(ui: HTMLElement): void {
  const triggerLabel = resolve('exportDialog.trigger');
  const trigger = [...ui.querySelectorAll('button')].find((b) => b.textContent?.includes(triggerLabel));
  assert.ok(trigger, 'ExportDialog renders its trigger button');
  click(trigger);
}

function selectSchema(optionPrefix: 'IFC2X3' | 'IFC4' | 'IFC4X3'): void {
  const combobox = [...document.querySelectorAll('[role="combobox"]')].at(-1);
  assert.ok(combobox, 'Schema selector combobox renders');
  click(combobox);
  const option = [...document.querySelectorAll('[role="option"]')].find((node) => {
    const text = node.textContent?.trim() ?? '';
    return optionPrefix === 'IFC4'
      ? text.startsWith('IFC4') && !text.startsWith('IFC4X3')
      : text.startsWith(optionPrefix);
  });
  assert.ok(option, `Schema option ${optionPrefix} renders`);
  click(option);
}

describe('ExportDialog — schema conversion, JSON delta, and STEP runner', () => {
  it('shows upgrade and downgrade notices when targeting schemas other than the source schema', async () => {
    const store = await parseIfc4Fixture();
    const model = { ...fixtureModel('tower.ifc'), ifcDataStore: store, schemaVersion: 'IFC4' as const };
    useViewerStore.setState({ ...fixtureModels(model), activeModelId: model.id, dirtyModels: new Set() });

    const ui = render(<ExportDialog surface="ribbon" />);
    openExportDialog(ui);

    const upgradeTitle = resolve('exportDialog.schemaUpgradeTitle');
    const downgradeTitle = resolve('exportDialog.schemaDowngradeTitle');
    assert.equal(shellText().includes(upgradeTitle), false, 'same schema renders no upgrade banner');
    assert.equal(shellText().includes(downgradeTitle), false, 'same schema renders no downgrade banner');

    selectSchema('IFC4X3');
    assert.ok(shellText().includes(upgradeTitle), 'IFC4 -> IFC4X3 renders upgrade notice');
    assert.ok(shellText().includes(resolve('exportDialog.conversionSummary', { source: 'IFC4', target: 'IFC4X3' })));

    selectSchema('IFC2X3');
    assert.ok(shellText().includes(downgradeTitle), 'IFC4 -> IFC2X3 renders downgrade notice');
    assert.ok(shellText().includes(resolve('exportDialog.conversionSummary', { source: 'IFC4', target: 'IFC2X3' })));

    selectSchema('IFC4');
    assert.equal(shellText().includes(upgradeTitle), false, 'returning to IFC4 clears upgrade banner');
    assert.equal(shellText().includes(downgradeTitle), false, 'returning to IFC4 clears downgrade banner');
  });

  it('counts pending entity mutations and downloads a changes-only JSON delta', async () => {
    const store = await parseIfc4Fixture();
    const view = new MutablePropertyView(store.properties, 'tower.ifc');
    const model = { ...fixtureModel('tower.ifc'), ifcDataStore: store, schemaVersion: 'IFC4' as const };
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: model.id,
      dirtyModels: new Set(),
      mutationViews: new Map([['tower.ifc', view]]),
      undoStacks: new Map(),
      redoStacks: new Map(),
      mutationBatchTags: new Map(),
      mutationVersion: 0,
      editEnabled: true,
      collabRoomId: null,
    });
    act(() => {
      useViewerStore.getState().setProperty('tower.ifc', 2, 'Pset_WallCommon', 'FireRating', 'REI 90', PropertyValueType.Label);
    });

    const ui = render(<ExportDialog surface="ribbon" initialChangesOnly />);
    openExportDialog(ui);

    assert.ok(shellText().includes(resolve('exportDialog.pendingChangesTitle')), 'renders Pending Changes banner');
    assert.ok(shellText().includes('1 entity has been modified'), 'displays 1 modified entity');

    const exportBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === resolve('exportDialog.exportButton'),
    );
    assert.ok(exportBtn && !exportBtn.disabled, 'Export action is enabled for changes-only JSON');
    click(exportBtn);

    await waitFor(
      () => downloadedNames().length === 1 && shellText().includes('Exported 1 changes as JSON'),
      'changes-only JSON download and summary did not complete',
    );
    assert.match(downloadedNames()[0], /_changes\.json$/, 'downloads _changes.json artifact');
    assert.ok(shellText().includes('Exported 1 changes as JSON'), 'displays JSON export summary');
  });

  it('runs a single-model IFC4 STEP export and downloads an .ifc file', async () => {
    const store = await parseIfc4Fixture();
    const model = { ...fixtureModel('tower.ifc'), ifcDataStore: store, schemaVersion: 'IFC4' as const };
    useViewerStore.setState({ ...fixtureModels(model), activeModelId: model.id, dirtyModels: new Set() });

    const ui = render(<ExportDialog surface="ribbon" />);
    openExportDialog(ui);

    const exportBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === resolve('exportDialog.exportButton'),
    );
    assert.ok(exportBtn && !exportBtn.disabled, 'Export action is enabled for single IFC4 model');
    click(exportBtn);

    await waitFor(
      () => downloadedNames().length === 1 && shellText().includes(resolve('exportDialog.resultSuccessTitle')),
      'STEP .ifc download and success summary did not complete',
    );
    assert.match(downloadedNames()[0], /_export\.ifc$/, 'downloads _export.ifc artifact');
    assert.ok(shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'displays Success result alert');
  });

  it('memoizes modifiedCount and IFC5 property probe across visibility updates while invalidating on mutations', async () => {
    const store = await parseIfc4Fixture();
    const view = new MutablePropertyView(store.properties, 'tower.ifc');
    const model = { ...fixtureModel('tower.ifc'), ifcDataStore: store, schemaVersion: 'IFC5' as const };
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: model.id,
      dirtyModels: new Set(),
      mutationViews: new Map([['tower.ifc', view]]),
      undoStacks: new Map(),
      redoStacks: new Map(),
      mutationBatchTags: new Map(),
      mutationVersion: 0,
      editEnabled: true,
      collabRoomId: null,
    });

    const ui = render(<ExportDialog surface="ribbon" />);
    openExportDialog(ui);
    await settle();

    const filterLabel = resolve('exportDialog.onlyKnownPropertiesLabel');
    assert.equal(shellText().includes(filterLabel), false, 'no custom IFC5 properties before edits');

    const getChangesSpy = mock.method(MutablePropertyView.prototype, 'getEffectiveChanges');
    const getModCountSpy = mock.method(MutablePropertyView.prototype, 'getModifiedEntityCount');

    act(() => {
      useViewerStore.setState({ hiddenEntities: new Set([999]) });
    });
    await settle();

    assert.equal(getChangesSpy.mock.callCount(), 0, 'visibility-only update reuses memoized IFC5 property probe');
    assert.equal(getModCountSpy.mock.callCount(), 0, 'visibility-only update reuses memoized modifiedCount');

    act(() => {
      useViewerStore.getState().setProperty('tower.ifc', 2, 'Pset_Custom', 'CustomTag', 'X1', PropertyValueType.Label);
    });
    await settle();

    assert.ok(shellText().includes(filterLabel), 'mutation invalidates IFC5 probe and reveals property filter');
    assert.ok(shellText().includes('1 entity has been modified'), 'mutation invalidates modifiedCount banner');
    assert.ok(getChangesSpy.mock.callCount() > 0);
    assert.ok(getModCountSpy.mock.callCount() > 0);
  });
});
