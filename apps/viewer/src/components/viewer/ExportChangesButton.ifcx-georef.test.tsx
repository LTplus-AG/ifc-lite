/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14804: an IFCX file holds no georeferencing edits. "Export modified IFC" says so and does not count them as exported,
 * while they stay among the edits the user can lose.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, OTHER, parseStep, seed, viewerHost } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry.js';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { unexportedEdits } from '@/lib/export/unexported-edits.js';
import { resetFeaturesForTest } from '@/lib/features';
import { toast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { StepExporter } from '@/lib/export/step-export-runtime';
import { useViewerStore } from '@/store';
import { ExportChangesButton } from './ExportChangesButton.js';

const NOTE = 'Georeferencing edits are not part of an IFCX file.';
const NOT_WRITTEN = 'These georeferencing edits cannot be written to the file.';
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
const store = () => useViewerStore.getState();
let written: Blob[] = [];
let said: string[] = [];

beforeEach(() => {
  resetFeaturesForTest();
  written = [];
  said = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
  for (const kind of ['success', 'info', 'error'] as const) {
    mock.method(toast, kind, (message: string) => { said.push(`${kind}: ${message}`); });
  }
});
afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
  resetFeaturesForTest();
});

async function open(...schemas: Array<'IFC4' | 'IFC5'>): Promise<void> {
  const bytes = new TextEncoder().encode(OTHER);
  seed(await Promise.all(schemas.map(async (schemaVersion, i) => model('ABC'[i], await parseStep(bytes), { schemaVersion }))));
}
const editGeoref = (id: string): void => act(() => {
  store().setGeorefFields(id, 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }]);
});
const editWall = (id: string): void => act(() => { store().setProperty(id, 50, 'Pset_WallCommon', 'TypeName', 'Edited type 7'); });

const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent?.trim().startsWith(text));
  assert.ok(found, `the button "${text}" renders`);
  return found;
}
/** Open the review; the text of the toolbar button that did. */
function review(): string {
  render(<TooltipProvider><ExportChangesButton surface="ribbon" /></TooltipProvider>);
  const opener = button(resolve('exportChangesButton.buttonLabel'));
  const label = opener.textContent ?? '';
  click(opener);
  return label;
}
const confirm = (): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')]
  .find(node => node.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'))!;
async function run(): Promise<string> {
  click(confirm());
  await waitFor(() => said.length > 0, 'no result was shown');
  return said.join('\n');
}
const operation = () => dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute',
  { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });

describe('Export modified IFC with georeferencing edits of an IFC5 model (#14804)', () => {
  it('only such edits: the review says why there is nothing to export, and they still count as edits to lose', async () => {
    await open('IFC5');
    editGeoref('A');
    assert.doesNotMatch(review(), /\d/, 'the button announces no number of changes');
    assert.ok(shell().includes(resolve('exportChangesReviewDialog.noPendingChanges')));
    assert.ok(shell().includes(NOTE));
    assert.equal(shell().includes(resolve('exportChangesReviewDialog.emptyStateMessage')), false, 'it does not claim that nothing changed');
    assert.equal(confirm().disabled, true);
    assert.equal(unexportedEdits().count, 1);
    const result = await operation();
    assert.equal(result.isError, true, result.text);
    assert.ok(result.text.includes(NOTE), result.text);
  });

  it('beside another edit: only that one is counted and written, and the result says what is missing', async () => {
    await open('IFC5');
    editGeoref('A');
    editWall('A');
    assert.match(review(), /1$/);
    assert.ok(shell().includes(NOTE));
    const result = await run();
    assert.match(result, /^info: Exported A\.ifcx \(1 change\)/);
    assert.ok(result.includes(NOTE));
    const file = await written[0].text();
    assert.equal(file.includes('EPSG:2056'), false);
    const { result: { files } } = (await operation()).structured as { result: { files: object[] } };
    assert.partialDeepStrictEqual(files, [{ changes: 1, georeferencing_left_out: true }]);
  });

  it('beside a changed IFC4 model: exports that one and names why the other is missing', async () => {
    await open('IFC4', 'IFC5');
    editGeoref('A');
    editGeoref('B');
    assert.match(review(), /1$/);
    const result = await run();
    assert.match(result, /Exported 1 of 2 models/);
    assert.ok(result.includes(NOTE));
    assert.match(downloadedNames()[0], /^A_.*\.ifc$/);
    assert.ok((await written[0].text()).includes('EPSG:2056'));
  });

  it('an undone edit of a value the file has is no change', async () => {
    const source = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001);\n#40=");
    seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion: 'IFC5' })]);
    act(() => { store().setGeorefField('A', 'mapConversion', 'eastings', 2600005, 2600000); });
    assert.equal(unexportedEdits().count, 1);
    act(() => { store().undo('A'); });
    assert.equal(unexportedEdits().count, 0);
  });

  const CONVERSION = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,-1.,$,$);\n#40=");
  const openConversion = async (schemaVersion: 'IFC4' | 'IFC5'): Promise<void> =>
    seed([model('A', await parseStep(new TextEncoder().encode(CONVERSION)), { schemaVersion })]);

  it('an ordinate that completes the rotation of an IFC5 model counts as an edit to lose', async () => {
    await openConversion('IFC5');
    act(() => { store().setGeorefField('A', 'mapConversion', 'xAxisOrdinate', 0); });
    assert.equal(unexportedEdits().count, 1);
    review();
    assert.ok(shell().includes(NOTE));
  });

  const editFactors = (): void => act(() => {
    store().setGeorefFields('A', 'mapConversion', ['factorX', 'factorY', 'factorZ'].map(field => ({ field, value: 2 })));
  });

  it('factors an IFC4 file cannot hold count as edits to lose, and the review says why there is no file', async () => {
    await openConversion('IFC4');
    editFactors();
    assert.equal(unexportedEdits().count, 1);
    assert.doesNotMatch(review(), /\d/);
    assert.ok(shell().includes(NOT_WRITTEN));
    assert.equal(confirm().disabled, true);
    const result = await operation();
    assert.ok(result.isError && result.text.includes(NOT_WRITTEN), result.text);
  });

  it('factors beside another edit of an IFC4 model: only that one is counted, and the result says what is missing', async () => {
    await openConversion('IFC4');
    editFactors();
    editWall('A');
    assert.match(review(), /1$/);
    const result = await run();
    assert.match(result, /^info: Exported A\.ifc \(1 change\)/);
    assert.ok(result.includes(NOT_WRITTEN));
    assert.doesNotMatch(await written[0].text(), /IFCMAPCONVERSIONSCALED/);
  });

  for (const schemas of [['IFC5', 'IFC4'], ['IFC4', 'IFC5']] as const) {
    it(`a failed IFC4 export beside an IFC5 model without a file names both reasons (${schemas.join(', ')})`, async () => {
      mock.method(StepExporter.prototype, 'exportAsync', async () => { throw new Error('Disk is full'); });
      mock.method(console, 'error', () => {});
      await open(...schemas);
      editGeoref('A');
      editGeoref('B');
      review();
      const result = await run();
      assert.match(result, /^error: .*Disk is full/);
      assert.ok(result.includes(NOTE), result);
    });

    it(`a partial success names the failure and the omission (${schemas.join(', ')})`, async () => {
      const original = StepExporter.prototype.exportAsync;
      let calls = 0;
      mock.method(StepExporter.prototype, 'exportAsync', async function (this: StepExporter, ...args: Parameters<typeof original>) {
        if (calls++ === 0) throw new Error('Disk is full');
        return original.apply(this, args);
      });
      mock.method(console, 'error', () => {});
      await open(...schemas, 'IFC4');
      for (const id of 'ABC') editGeoref(id);
      review();
      const result = await run();
      assert.match(result, /^info: Exported 1 of 3 models .*Disk is full/);
      assert.ok(result.includes(NOTE), result);
    });
  }

  it('an undone edit of a coordinate the IFC4 file lacks still counts, because the export writes the 0', async () => {
    const source = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,$,400.,1.,0.,0.001);\n#40=");
    seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion: 'IFC4' })]);
    act(() => { store().setGeorefField('A', 'mapConversion', 'northings', 5, 0); });
    act(() => { store().undo('A'); });
    assert.match(review(), /1$/);
    await run();
    assert.match(await written[0].text(), /#36=IFCMAPCONVERSION\(#20,#35,2600000\.,0\.,/);
  });
});
