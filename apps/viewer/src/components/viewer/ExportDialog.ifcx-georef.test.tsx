/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14719: an IFCX file holds no georeferencing edits. The dialog says so before and after the export, and does not
 * count them as pending changes of that file. For IFC and for the JSON delta, the count says whether that file will hold
 * other georeferencing than the model's own.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry.js';
import { changesAxis, writesGeoreferencing } from '@/lib/geo/georef-changes';
import { useViewerStore } from '@/store';
import { ExportDialog } from './ExportDialog.js';
import { chooseMerged } from './export-dialog-scope.test-support';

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
/** The same, turned by 90 degrees. */
const TURNED = GEOREFERENCED.replace('400.,1.,0.,', '400.,0.,1.,');
/** The same, stating neither rotation nor scale; the panel shows 0 degrees and scale 1. */
const NO_ROTATION = GEOREFERENCED.replace('400.,1.,0.,0.001', '400.,$,$,$');
/** IFC2X3, georeferenced by property sets only: Eastings 2600000, CRS EPSG:2056. */
const EPSET = new URL('../../../../../packages/georef-check/fixtures/clean-ifc2x3-epset.ifc', import.meta.url);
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

  const axis = (degrees: number) => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  const turn = (from: number, to: number): void => act(() => {
    const [x, y] = axis(to), [oldX, oldY] = axis(from);
    store().setGeorefFields('A', 'mapConversion', [{ field: 'xAxisAbscissa', value: x, oldValue: oldX }, { field: 'xAxisOrdinate', value: y, oldValue: oldY }]);
  });
  // Undo and typing the old value back both leave that value in the session's edits. `written`: what an IFC4 export then
  // writes differently from the file, so that it counts there.
  const unchanged: Array<{ name: string; edit: () => void; source?: string; written?: RegExp }> = [
    { name: 'changed and undone', edit: () => { editField('mapConversion', 'eastings', EASTING, 2600000); undo(); } },
    { name: 'changed and typed back', edit: () => { editField('mapConversion', 'eastings', EASTING, 2600000); editField('mapConversion', 'eastings', 2600000, EASTING); } },
    // The panel shows a missing coordinate as 0, and the export writes that 0.
    { name: 'missing in the file, changed and undone', edit: () => { editField('mapConversion', 'northings', 5, 0); undo(); }, written: /#36=IFCMAPCONVERSION\(#20,#35,2600000\.,0\.,/ },
    { name: 'CRS name changed and typed back', edit: () => { editField('projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056'); editField('projectedCRS', 'name', 'EPSG:2056', 'EPSG:21781'); } },
    { name: 'map unit chosen and cleared', edit: () => { editField('projectedCRS', 'mapUnit', 'METRE'); editField('projectedCRS', 'mapUnit', '', 'METRE'); } },
    // The cosine of 90 degrees is 6e-17, not the 0 of the file.
    { name: 'rotation typed back', source: TURNED, edit: () => { turn(90, 30); turn(30, 90); }, written: /#36=IFCMAPCONVERSION\(.*6\.12\d*E-17/i },
    { name: 'default rotation typed back', source: NO_ROTATION, edit: () => { turn(0, 30); turn(30, 0); }, written: /#36=IFCMAPCONVERSION\(.*400\.,1\.,0\.,\$\)/ },
    { name: 'default scale typed back', source: NO_ROTATION, edit: () => { editField('mapConversion', 'scale', 2); editField('mapConversion', 'scale', 1, 2); }, written: /#36=IFCMAPCONVERSION\(.*400\.,\$,\$,1\.\)/ },
  ];
  for (const { name, edit, source = GEOREFERENCED, written: change } of unchanged) {
    it(`a value of the file ${name}: not noted for IFCX, ${change ? 'counted' : 'not counted'} for IFC4`, async () => {
      await openModel('IFC5', source);
      edit();
      assert.ok(store().georefMutations.get('A'), 'the session still holds an entry');
      open(false);
      assert.ok(await run());
      assert.equal(notes(), 0);
      cleanup();
      clearDownloads();
      written = [];
      await openModel('IFC4', source);
      edit();
      open(false);
      assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), Boolean(change));
      if (change) assert.ok(shell().includes(count(1)));
      const file = await run();
      const records = (text: string | null) => text?.split('\n').filter(line => /=IFC(PROJECTEDCRS|MAPCONVERSION)\(/.test(line)).join('\n');
      if (change) assert.match(records(file) ?? '', change);
      else assert.equal(records(file), records(source), 'the records of the file are unchanged');
    });
  }

  it('an ordinate that completes the rotation of the file is noted for IFCX', async () => {
    // -1 without an ordinate is no rotation; ordinate 0 makes it one of 180 degrees.
    await openModel('IFC5', GEOREFERENCED.replace('400.,1.,0.,', '400.,-1.,$,'));
    editField('mapConversion', 'xAxisOrdinate', 0);
    open(true);
    assert.equal(notes(), 1);
  });

  it('axis values are compared as one direction', () => {
    const changed = (file: [number?, number?] | null, edited: [number?, number?]) =>
      changesAxis(file ? { xAxisAbscissa: file[0], xAxisOrdinate: file[1] } : undefined, { xAxisAbscissa: edited[0], xAxisOrdinate: edited[1] });
    assert.equal(changed([-1], [undefined, 0]), true, 'ordinate 0 completes 180 degrees');
    assert.equal(changed([undefined, 1], [0]), true, 'abscissa 0 completes 90 degrees');
    assert.equal(changed([1], [undefined, 0]), false);
    assert.equal(changed([-1], [-1]), false, 'typed back beside a missing value');
    assert.equal(changed([-1], [-2]), true);
    assert.equal(changed([], [1, 0]), false);
    assert.equal(changed([], [2, 0]), true, 'the panel shows another abscissa');
    assert.equal(changed([], [Math.cos(1), Math.sin(1)]), true);
    assert.equal(changed([0, 1], [Math.cos(Math.PI / 2), 1]), false, 'rounding of an angle typed back');
    assert.equal(changed(null, [1, 0]), true, 'the file has no conversion');
    assert.equal(changed([1, 0], []), false);
  });

  for (const scope of ['single', 'merged'] as const) {
    it(`property sets only, typed back, exported to IFC4 (${scope}): counted, because new records are written`, async () => {
      const store2x3 = await parseStep(await readFile(EPSET));
      const models = [model('A', store2x3, { schemaVersion: 'IFC4' })];
      if (scope === 'merged') models.push(model('B', await parseStep(new TextEncoder().encode(OTHER)), { schemaVersion: 'IFC4' }));
      seed(models);
      editField('mapConversion', 'eastings', EASTING, 2600000);
      editField('mapConversion', 'eastings', 2600000, EASTING);
      editField('projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056');
      editField('projectedCRS', 'name', 'EPSG:2056', 'EPSG:21781');
      open(false);
      if (scope === 'merged') await chooseMerged();
      assert.ok(shell().includes(count(1)), shell());
      const file = await run();
      assert.match(file ?? '', /=IFCPROJECTEDCRS\('EPSG:2056'/);
      assert.match(file ?? '', /=IFCMAPCONVERSION\(#\d+,#\d+,2600000\.,1199650\.,540\./);
    });
  }

  it('a typed-back value of a record the session deleted counts for IFC, because the export writes a new record', async () => {
    const file = await parseStep(new TextEncoder().encode(GEOREFERENCED));
    const edits = { projectedCRS: { name: 'EPSG:2056' } };
    assert.equal(writesGeoreferencing(file, edits, { isDeleted: () => false }), false);
    assert.equal(writesGeoreferencing(file, edits, { isDeleted: id => id === 35 }), true);
  });

  it('JSON delta: a value typed back is counted, because both steps are in the file', async () => {
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    editField('mapConversion', 'eastings', 2600000, EASTING);
    open(true);
    assert.ok(shell().includes(count(1)));
    assert.equal(JSON.parse(await run() ?? '').mutations.length, 2);
  });

  it('JSON delta: an undone value is neither counted nor written', async () => {
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'northings', 5, 0);
    undo();
    open(true);
    assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false);
    assert.deepEqual(JSON.parse(await run() ?? '').mutations, []);
  });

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
