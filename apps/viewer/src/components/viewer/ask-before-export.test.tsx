/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16106: the viewer asks before it exports a file whose sizes, positions or values are or may be wrong. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import type { ExportWarningCode } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { exportWarningsEn } from '@/i18n/catalogues/export-warnings.en';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { exportWarnings, warningOfModel } from '@/lib/export/export-warnings';
import type { ExportWarning } from '@/lib/export/shown-warning';
import { useViewerStore } from '@/store';
import { parseStep } from '@/test/agent-tools-fixture';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { advance, cleanup, click, press, render, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { confirmExport, warningsNotAsked } from './ask-before-export';
import { chooseMerged, exportButton, openExportDialog, shellText } from './export-dialog-scope.test-support';
import { ExportChangesButton } from './ExportChangesButton';
import { ExportChangesWarnings } from './ExportChangesWarnings';
import { ExportDialog } from './ExportDialog';

const SIZES = 'Export with wrong sizes or positions?', VALUES = 'Export with wrong values?';
const UNDO = 'To keep the right sizes, cancel and undo the deletion.';
const ASKED: Partial<Record<ExportWarningCode, string>> = {
  deletedProjectElements: SIZES, deletedProjectMap: SIZES, deletedProjectUnknownUnit: SIZES, deletedProjectMapUnknownUnit: SIZES,
  mergeUncoveredSchema: SIZES, mergeScaleLeft: SIZES, georefSetsSessionEdited: SIZES, georefSetsDifferentKind: SIZES, georefSetsNoUnit: SIZES,
  georefSetsNotRewritable: SIZES, georefSetsOtherCopies: SIZES, georefSetsExplicitUnit: SIZES, georefSetsDeltaOnly: SIZES,
  unwrittenUnit: VALUES, unreadableUnit: VALUES, mergeUnitsNotConverted: VALUES,
};

/** Two projects, each with a wall: A in metres with #1 and #12, B in millimetres with #101 and #112. With `mass`, the prefix of its gram, only A. */
const file = (mass?: string) => parseStep(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${([[0, 'A', '$'], [100, 'B', '.MILLI.']] as const).slice(0, mass === undefined ? 2 : 1).map(([at, name, prefix]) => `#${at + 1}=IFCPROJECT('0Project${name}00000000000${at + 1}0',$,'${name}',$,$,$,$,(#${at + 6}),#${at + 2});
#${at + 2}=IFCUNITASSIGNMENT((#${at + 3}${at === 0 ? ',#4' : ''}));
#${at + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#${at + 6}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${at + 7},$);
#${at + 7}=IFCAXIS2PLACEMENT3D(#${at + 8},$,$);
#${at + 8}=IFCCARTESIANPOINT((0.,0.,0.));
#${at + 10}=IFCSITE('0Site${name}00000000000000${at ? '' : '00'}${at + 1}',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${at + 11}=IFCRELAGGREGATES('0Agg${name}000000000000000${at ? '' : '00'}${at + 1}',$,$,$,#${at + 1},(#${at + 10}));
#${at + 12}=IFCWALL('0Wall${name}00000000000000${at ? '' : '00'}${at + 1}',$,'Wall ${name}',$,$,$,$,$,$);
#${at + 13}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Con${name}000000000000000${at ? '' : '00'}${at + 1}',$,$,$,(#${at + 12}),#${at + 10});`).join('\n')}
#4=IFCSIUNIT(*,.MASSUNIT.,${mass ?? '.KILO.'},.GRAM.);
ENDSEC;
END-ISO-10303-21;
`));

const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const questionLines = () => [...question()?.querySelectorAll('li') ?? []].map((line) => line.textContent ?? '');
const choose = (label: string) => click([...question()!.querySelectorAll('button')].find((button) => button.textContent === label)!);
/** Both the question and the export are over. */
const closed = () => waitFor(() => question() === null && [...document.querySelectorAll('button')].some((each) => !each.disabled && /^Export( modified IFC.*)?$/.test(each.textContent?.trim() ?? '')), 'the question did not close');
const asked = () => waitFor(() => question() !== null, 'the viewer did not ask');

const initial = useViewerStore.getState();
const blobs: Blob[] = [];
const createObjectURL = URL.createObjectURL;
before(async () => { for (const tag of ['de', 'fr', 'it', 'ru']) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default); });
beforeEach(() => {
  clearDownloads(); blobs.length = 0;
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return createObjectURL(blob); };
});
afterEach(() => {
  cleanup(); mock.restoreAll(); URL.createObjectURL = createObjectURL;
  act(() => { setLocale('en'); useViewerStore.setState(initial, true); });
});

/** The models in the store, each `edit`ed as a user does. */
async function open(edit: (id: string) => void, ...ids: [id: string, mass?: string][]) {
  const models = await Promise.all(ids.map(async ([id, mass], index) => (
    { ...fixtureModel(id, { idOffset: index * 1000 }), ifcDataStore: await file(mass), schemaVersion: 'IFC4' as const, maxExpressId: 200 })));
  act(() => {
    useViewerStore.setState({ ...fixtureModels(...models), activeModelId: models[0].id, dirtyModels: new Set(), mutationViews: new Map(), undoStacks: new Map(),
      redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(), storeEditors: new Map(), georefMutations: new Map(), editEnabled: true, collabRoomId: null });
    for (const [id] of ids) edit(id);
  });
}
const deleteProjectA = (id: string) => assert.equal(useViewerStore.getState().removeEntity(id, 1), true, 'setup: the project is deleted');
const noUnit = (id: string) => {
  const view = new MutablePropertyView(null, id);
  useViewerStore.getState().registerMutationView(id, view);
  view.setProperty(12, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
  useViewerStore.getState().bumpMutationVersion();
};

/** The bytes of download `index`, without the time of the export. */
const written = async (index: number) => (await blobs[index].text()).replace(/FILE_NAME\([^;]*;/, '');

describe('which warnings are asked about', () => {
  const warning = (code: string): ExportWarning => exportWarnings({
    warnings: [code], warningDetails: [{ message: code, code: code as ExportWarningCode, params: { count: 2, project: '#1', units: 'MASSUNIT' } }],
  })[0];
  const codes = Object.keys(exportWarningsEn).map((key) => key.slice('exportWarning.'.length)).filter((code) => !code.includes('.'));

  for (const code of codes) {
    const title = ASKED[code as ExportWarningCode];
    it(`${code}: ${title ?? 'no question'}`, async () => {
      render(<ConfirmDialogHost />);
      // On its own, and as a merge quotes it after the name of a model.
      for (const each of [warning(code), warningOfModel('House', warning(code))]) {
        const answer = confirmExport([{ name: 'a', modelIds: [], warnings: ['A plain line.', each] }], resolve);
        assert.deepEqual(warningsNotAsked(['A plain line.', each]), title ? ['A plain line.'] : ['A plain line.', each]);
        if (!title) { assert.equal(await answer, true); continue; }
        await asked();
        assert.match(question()!.textContent ?? '', new RegExp(`^${title.replace('?', '\\?')}In the exported file:`));
        assert.equal(questionLines().length, 1);
        choose('Export anyway');
        assert.equal(await answer, true);
      }
    });
  }

  it('says of each of them, in every language, that something is or may be wrong', () => {
    const WRONG = { en: /wrong|may not|times their real size/, de: /falsch|möglicherweise|-Fache/, fr: /fauss|mauvais|peut-être|multipliée/, it: /errat|sbagliato|potrebbero|moltiplicata/, ru: /неверн|не на том|могли|умножены/ };
    for (const [tag, wrong] of Object.entries(WRONG)) {
      setLocale(tag);
      for (const code of Object.keys(ASKED)) {
        const line = resolve(`exportWarning.${code as ExportWarningCode}`, { count: 2, countDisplay: '2' });
        assert.match(line, wrong, `${tag} ${code}`);
      }
    }
  });
});

describe('Export IFC', () => {
  const show = () => openExportDialog(render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>), 'Export IFC');

  it('asks after the deletion of a project: Cancel and Esc write no file, Export anyway writes what the export made', async () => {
    await open(deleteProjectA, ['house.ifc']);
    const toasts = (['error', 'info', 'success'] as const).map((kind) => mock.method(toast, kind));
    show();
    click(exportButton());
    await asked();
    assert.match(question()!.textContent ?? '', new RegExp(`^${SIZES.replace('?', '\\?')}In the exported file:IfcProject #1 "A" was deleted.*0\\.001 times their real size.*${UNDO}CancelExport anyway$`));
    assert.equal(document.activeElement?.textContent, 'Cancel');
    for (const stop of [() => choose('Cancel'), () => press(question()!, 'Escape')]) {
      if (!question()) { click(exportButton()); await asked(); }
      stop();
      await closed();
      assert.deepEqual(downloadedNames(), []);
      assert.doesNotMatch(shellText(), /Success|Error|warning/);
    }
    assert.deepEqual(toasts.map((each) => each.mock.callCount()), [0, 0, 0]);

    click(exportButton()); await asked(); choose('Export anyway');
    await waitFor(() => downloadedNames().length === 1, 'no file');
    await waitFor(() => /Success/.test(shellText()), 'no result');
    assert.doesNotMatch(shellText(), /was deleted/, 'not told a second time');
    assert.match(shellText(), /1 warningRelationship #11 .* was left out/, 'the others are');
    // The same model exported with no question, from the exporter.
    const { exportModelStep } = await import('@/lib/export/model-step-export');
    const state = useViewerStore.getState();
    const plain = await exportModelStep({ modelId: 'house.ifc', dataStore: state.models.get('house.ifc')!.ifcDataStore!, mutationView: state.mutationViews.get('house.ifc'),
      scheduleState: null, options: { schema: 'IFC4', applyMutations: true, includeGeometry: true, preserveSource: 'prefer',
        description: 'Exported from IFClite with 1 modifications', application: 'IFClite' } });
    const bytes = await new Blob([plain.content as BlobPart]).text();
    assert.match(bytes, /IFCWALL/);
    assert.equal(await written(0), bytes.replace(/FILE_NAME\([^;]*;/, ''));
  });

  it('speaks of Undo only while Undo still holds the deletion', async () => {
    await open((id) => { deleteProjectA(id); useViewerStore.setState({ undoStacks: new Map() }); }, ['house.ifc']);
    show();
    click(exportButton());
    await asked();
    assert.doesNotMatch(question()!.textContent ?? '', /undo/);
    choose('Cancel');
  });

  it('asks nothing when the deletion was undone, and for an edit that is written in full', async () => {
    await open((id) => {
      deleteProjectA(id); useViewerStore.getState().undo(id);
      useViewerStore.getState().setProperty(id, 12, 'Pset_New', 'A', 'x', PropertyValueType.Label);
    }, ['house.ifc']);
    show();
    click(exportButton());
    await waitFor(() => downloadedNames().length === 1, 'no file');
    assert.equal(question(), null);
  });

  it('asks about merged models with another mass unit, but not when the user said the units are the same', async () => {
    await open(() => {}, ['house.ifc', '.KILO.'], ['annex.ifc', '$']);
    show();
    await chooseMerged();
    click(exportButton());
    await asked();
    assert.match(question()!.textContent ?? '', /^Export with wrong values\?.*MASSUNIT.*and may be wrong\.CancelExport anyway$/);
    choose('Cancel');
    await closed();
    assert.deepEqual(downloadedNames(), []);
    click(exportButton()); await asked(); choose('Export anyway');
    await waitFor(() => downloadedNames().length === 1, 'no file');
    assert.doesNotMatch(shellText(), /MASSUNIT/);

    const units = [...document.querySelectorAll('[role="combobox"]')].find((node) => node.textContent?.includes('Keep each unit'))!;
    press(units, 'ArrowDown'); await advance(10);
    click([...document.querySelectorAll('[role="option"]')].find((node) => node.textContent?.includes('Assume shared unit'))!); await advance(10);
    click(exportButton());
    await waitFor(() => downloadedNames().length === 2, 'no second file');
    assert.equal(question(), null);
  });
});

describe('Export modified IFC', () => {
  const button = (label: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.includes(label))!;
  const start = async () => {
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /><ExportChangesWarnings /><ConfirmDialogHost /></TooltipProvider>);
    await act(async () => { button('Export modified IFC').click(); });
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((each) => each.textContent?.trim().startsWith('Export'))!.click(); });
    await asked();
  };

  it('asks once for all files and names the one each line is about', async () => {
    await open((id) => (id === 'house.ifc' ? deleteProjectA : noUnit)(id), ['house.ifc'], ['annex.ifc']);
    const toasts = (['error', 'info', 'success'] as const).map((kind) => mock.method(toast, kind));
    await start();
    assert.match(question()!.textContent ?? '', new RegExp(SIZES.replace('?', '\\?')));
    assert.equal(questionLines().length, 2);
    assert.match(questionLines()[0], /^house\S*: IfcProject #1 "A" was deleted/);
    assert.match(questionLines()[1], /^annex\S*: The unit "furlong" could not be written.*may be wrong/);
    assert.ok(question()!.textContent?.includes(UNDO));
    choose('Cancel');
    await closed();
    assert.deepEqual(downloadedNames(), []);
    assert.deepEqual(toasts.map((each) => each.mock.callCount()), [0, 0, 0]);
  });

  it('does not list the warnings of the question again, and keeps the others', async () => {
    await open((id) => {
      noUnit(id);
      useViewerStore.setState({ georefMutations: new Map([[id, { projectedCRS: { name: 'EPSG:2056', mapUnit: 'VENDOR UNIT' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } }]]) });
    }, ['annex.ifc']);
    await start();
    assert.equal(questionLines().length, 1);
    assert.match(questionLines()[0], /^The unit "furlong"/);
    choose('Export anyway');
    await waitFor(() => document.querySelector('[role="dialog"] section li') !== null, 'the other warning is not listed');
    assert.equal(downloadedNames().length, 1);
    const told = [...document.querySelectorAll('[role="dialog"] section li')].map((line) => line.textContent ?? '');
    assert.equal(told.length, 1);
    assert.match(told[0], /VENDOR UNIT/);
  });

  it('refuses a file that an edit made while the question was open is not in', async () => {
    await open(noUnit, ['annex.ifc']);
    const error = mock.method(toast, 'error', () => {});
    await start();
    act(() => { useViewerStore.getState().setProperty('annex.ifc', 12, 'Pset_Late', 'B', 'late', PropertyValueType.Label); });
    choose('Export anyway');
    await waitFor(() => error.mock.callCount() === 1, 'no refusal');
    assert.equal(error.mock.calls[0].arguments[0], resolve('notices.export.changedMeanwhile'));
    assert.deepEqual(downloadedNames(), []);
  });
});
