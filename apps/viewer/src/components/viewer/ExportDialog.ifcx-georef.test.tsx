/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14719: an IFCX file holds no georeferencing edits. The dialog says so before and after the export, and does not
 * count them as pending changes of that file.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry.js';
import { useViewerStore } from '@/store';
import { ExportDialog } from './ExportDialog.js';

const WALL = 50;
const EASTING = 2600123.25;
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
const store = () => useViewerStore.getState();
let written: Blob[] = [];

beforeEach(() => {
  written = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
});
afterEach(() => {
  cleanup();
  clearDownloads();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
});

async function openModel(schemaVersion: 'IFC4' | 'IFC5', source = OTHER): Promise<void> {
  seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion })]);
}
/** The file has its own georeferencing, whose conversion states no Northings. */
const GEOREFERENCED = OTHER.replace('#40=', `#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#36=IFCMAPCONVERSION(#20,#35,2600000.,$,400.,1.,0.,0.001);
#40=`);
/** One edit as the panel makes it: with the value it showed before. */
const editField = (entity: 'projectedCRS' | 'mapConversion', field: string, value: string | number, oldValue?: string | number): void =>
  act(() => store().setGeorefField('A', entity, field, value, oldValue));
const undo = (): void => act(() => { store().undo('A'); });
const editGeoref = (): void => act(() => {
  store().setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }]);
  store().setGeorefFields('A', 'mapConversion', [
    { field: 'eastings', value: EASTING }, { field: 'northings', value: 1200456.5 }, { field: 'orthogonalHeight', value: 400 },
  ]);
});
const editWall = (): void => act(() => { store().setProperty('A', WALL, 'Pset_WallCommon', 'TypeName', 'Edited type 7'); });

const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
const NOTE = resolve('exportDialog.ifcxGeorefNote');
const NOTHING = resolve('exportChangesReviewDialog.noPendingChanges');
const count = (n: number): string => resolve('exportDialog.pendingChangesDescription', { count: n, countDisplay: n });
/** How often the dialog shows the note. */
const notes = (): number => shell().split(NOTE).length - 1;

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
  assert.ok(found, `the button "${label}" renders`);
  return found;
}
function open(changesOnly: boolean): void {
  render(<ExportDialog surface="ribbon" initialChangesOnly={changesOnly} />);
  click(button(resolve('exportDialog.trigger')));
}
/** Run the open dialog's export; the text of the file it downloaded, or null when it refused. */
async function run(): Promise<string | null> {
  click(button(resolve('exportDialog.exportButton')));
  await waitFor(() => shell().includes(resolve('exportDialog.resultSuccessTitle')) || shell().includes(NOTHING),
    'the dialog showed neither a success nor the refusal');
  return downloadedNames().length ? written[0].text() : null;
}

describe('georeferencing edits in the export dialog (#14719)', () => {
  it('changes-only IFCX with only georeferencing edits: counts nothing, writes nothing and says why', async () => {
    await openModel('IFC5');
    editGeoref();
    open(true);
    assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false, 'no pending changes are announced');
    assert.equal(notes(), 1, 'the dialog says so before the export');
    assert.equal(await run(), null);
    assert.equal(notes(), 2, 'the refusal gives the reason');
  });

  it('changes-only IFCX with another edit: counts and writes that one, and says what is missing', async () => {
    await openModel('IFC5');
    editGeoref();
    editWall();
    open(true);
    assert.ok(shell().includes(count(1)));
    assert.equal(notes(), 1);
    const file = await run();
    assert.ok(file?.includes('Edited type 7'), 'the new property value is in the file');
    assert.equal(file?.includes(String(EASTING)), false);
    assert.equal(notes(), 2);
  });

  it('full IFCX: the file is written without the edits, and the dialog says so', async () => {
    await openModel('IFC5');
    editGeoref();
    open(false);
    assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false);
    assert.equal(notes(), 1);
    const file = await run();
    assert.ok(file, 'the model is written');
    assert.equal(file.includes(String(EASTING)) || file.includes('EPSG:2056'), false, 'the edits are not in the file');
    assert.equal(notes(), 2);
  });

  it('IFCX without georeferencing edits, also after undo: no note', async () => {
    await openModel('IFC5');
    act(() => { store().setGeorefField('A', 'projectedCRS', 'name', 'EPSG:2056'); });
    while (store().undoStacks.get('A')?.length) act(() => { store().undo('A'); });
    editWall();
    open(false);
    assert.ok(await run());
    assert.equal(notes(), 0);
  });

  // Undo and typing the old value back both leave that value in the session's edits.
  const unchanged: Array<[string, () => void]> = [
    ['changed and undone', () => { editField('mapConversion', 'eastings', EASTING, 2600000); undo(); }],
    ['changed and typed back', () => { editField('mapConversion', 'eastings', EASTING, 2600000); editField('mapConversion', 'eastings', 2600000, EASTING); }],
    // The panel shows a missing coordinate as 0.
    ['missing in the file, changed and undone', () => { editField('mapConversion', 'northings', 5, 0); undo(); }],
    ['CRS name changed and typed back', () => { editField('projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056'); editField('projectedCRS', 'name', 'EPSG:2056', 'EPSG:21781'); }],
    ['map unit chosen and cleared', () => { editField('projectedCRS', 'mapUnit', 'METRE'); editField('projectedCRS', 'mapUnit', '', 'METRE'); }],
  ];
  for (const [name, edit] of unchanged) {
    it(`a value of the file ${name}: neither noted nor counted`, async () => {
      await openModel('IFC5', GEOREFERENCED);
      edit();
      assert.ok(store().georefMutations.get('A'), 'the session still holds an entry');
      open(false);
      assert.ok(await run());
      assert.equal(notes(), 0);
      cleanup();
      clearDownloads();
      await openModel('IFC4', GEOREFERENCED);
      edit();
      open(false);
      assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false);
    });
  }

  it('a value of the file that stays changed is noted, and counted for IFC4', async () => {
    await openModel('IFC5', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    open(true);
    assert.equal(notes(), 1);
    cleanup();
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    open(false);
    assert.ok(shell().includes(count(1)));
  });

  it('IFC4: the edits are counted and written, without the note', async () => {
    await openModel('IFC4');
    editGeoref();
    open(false);
    assert.ok(shell().includes(count(1)));
    const file = await run();
    assert.ok(file?.includes('EPSG:2056') && file.includes(String(EASTING)));
    assert.equal(notes(), 0);
  });
});
