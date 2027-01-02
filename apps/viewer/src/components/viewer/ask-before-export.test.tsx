/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #16106: the viewer asks before it exports a file whose sizes, positions or values are or may be wrong. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act } from 'react';
import * as collab from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import type { ExportWarningCode } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { confirmDialog, ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { PortalContainerProvider } from '@/components/ui/portal-container';
import { toast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { exportWarningsEn } from '@/i18n/catalogues/export-warnings.en';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { buildGeometryResultFromMeshes } from '@/lib/collab/geometry-sync';
import { rememberCarry } from '@/lib/collab/placement-carry';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { beginCollabAttempt, collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { __resetAbsorbedEmbeddedMarkupForTests, absorbEmbeddedMarkup } from '@/lib/drawing2d-markup/drawing-markup-absorbed';
import { exportWarnings, warningOfModel } from '@/lib/export/export-warnings';
import { refusal } from '@/lib/refusal';
import { shownWarning, type ExportWarning } from '@/lib/export/shown-warning';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { useViewerStore } from '@/store';
import { reconcilePlacement } from '@/store/slices/collabSlice.placement';
import { markGap } from '@/store/slices/mutation-history-gap';
import { fileBytes, parseStep } from '@/test/agent-tools-fixture';
import { joiner, ownerShare } from '@/test/collab-room-harness';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { advance, cleanup, click, press, render, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { askBeforeExport } from './ask-before-export';
import { chooseMerged, exportButton, openExportDialog, shellText } from './export-dialog-scope.test-support';
import { ExportChangesButton } from './ExportChangesButton';
import { ExportChangesWarnings } from './ExportChangesWarnings';
import { ExportDialog } from './ExportDialog';

const SIZES = 'Export with wrong sizes or positions?', VALUES = 'Export with wrong values?';
const UNDO = 'To keep the right sizes, cancel and undo the deletion.';
const ASKED: Partial<Record<ExportWarningCode | 'sessionLeftOut' | 'sessionLeftOutWhy', string>> = {
  deletedProjectElements: SIZES, deletedProjectMap: SIZES, deletedProjectUnknownUnit: SIZES, deletedProjectMapUnknownUnit: SIZES,
  georefMapUnit: SIZES, georefPartialFactors: SIZES, georefFactorsOnUnscaled: SIZES, georefScaledUndeclared: SIZES,
  mergeUncoveredSchema: SIZES, mergeImplicitMapUnit: SIZES, mergeScaleLeft: SIZES, mergeFederated: SIZES, georefSetsSessionEdited: SIZES, georefSetsDifferentKind: SIZES, georefSetsNoUnit: SIZES,
  georefSetsNotRewritable: SIZES, georefSetsOtherCopies: SIZES, georefSetsExplicitUnit: SIZES, georefSetsDeltaOnly: SIZES,
  anonymizeSeveralRoots: SIZES, sessionLeftOut: SIZES, sessionLeftOutWhy: SIZES,
  unwrittenUnit: VALUES, unreadableUnit: VALUES,
};

type MapConversion = NonNullable<NonNullable<ReturnType<ReturnType<typeof useViewerStore.getState>['georefMutations']['get']>>['mapConversion']>;
interface Fixture { /** The prefix of the metre of each project. */ projects?: readonly string[]; /** The prefix of the gram. */ mass?: string; schema?: 'IFC2X3' | 'IFC4'; /** More units of the first project. */ units?: readonly number[]; /** More records. */ more?: string; /** The placement of the wall of A. */ at?: string }
/** Projects A, B, ... each with a wall: A has #1 and #12, B #101 and #112, and so on. */
const step = ({ projects = ['$', '.MILLI.'], mass = '.KILO.', schema = 'IFC4', units = [], more = '', at: placement = '$' }: Fixture = {}) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${projects.map((prefix, index) => {
    const at = index * 100, name = 'ABC'[index], guid = (kind: string) => `'${`0${kind}${name}`.padEnd(22, '0')}'`;
    return `#${at + 1}=IFCPROJECT(${guid('Project')},$,'${name}',$,$,$,$,(#${at + 6}),#${at + 2});
#${at + 2}=IFCUNITASSIGNMENT((#${at + 3}${at === 0 ? [4, ...units].map((id) => `,#${id}`).join('') : ''}));
#${at + 3}=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#${at + 6}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${at + 7},$);
#${at + 7}=IFCAXIS2PLACEMENT3D(#${at + 8},$,$);
#${at + 8}=IFCCARTESIANPOINT((0.,0.,0.));
#${at + 10}=IFCSITE(${guid('Site')},$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${at + 11}=IFCRELAGGREGATES(${guid('Agg')},$,$,$,#${at + 1},(#${at + 10}));
#${at + 12}=IFCWALL(${guid('Wall')},$,'Wall ${name}',$,$,${at === 0 ? placement : '$'},$,$${schema === 'IFC4' ? ',$' : ''});
#${at + 13}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid('Con')},$,$,$,(#${at + 12}),#${at + 10});`; }).join('\n')}
#4=IFCSIUNIT(*,.MASSUNIT.,${mass},.GRAM.);
${more}
ENDSEC;
END-ISO-10303-21;
`);
const file = (fixture?: Fixture) => parseStep(step(fixture));

const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const questionLines = () => [...question()?.querySelectorAll('li') ?? []].map((line) => line.textContent ?? '');
const choose = (label: string) => click([...question()!.querySelectorAll('button')].find((button) => button.textContent === label)!);
/** Both the question and the export are over. */
const closed = () => waitFor(() => question() === null && [...document.querySelectorAll('button')].some((each) => !each.disabled && /^Export( modified IFC.*)?$/.test(each.textContent?.trim() ?? '')), 'the question did not close');
/** The question is open. An export that ends without one fails here at once. */
async function asked(before = downloadedNames().length, over = () => downloadedNames().length > before) {
  await waitFor(() => question() !== null || over(), 'neither a question nor a file');
  assert.ok(question(), 'the viewer did not ask');
}
const askedFor = (answer: Promise<unknown>) => { let over = false; void answer.then(() => { over = true; }); return asked(0, () => over); };

const initial = useViewerStore.getState();
const blobs: Blob[] = [];
const createObjectURL = URL.createObjectURL;
before(async () => { for (const tag of ['de', 'fr', 'it', 'ru']) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default); });
beforeEach(() => {
  clearDownloads(); blobs.length = 0;
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return createObjectURL(blob); };
});
afterEach(() => {
  cleanup(); mock.restoreAll(); liveCollabAttempt()?.retire(); __resetAbsorbedEmbeddedMarkupForTests(); URL.createObjectURL = createObjectURL;
  act(() => { setLocale('en'); useViewerStore.setState(initial, true); });
});

type Opened = readonly [id: string, store?: Fixture | IfcDataStore | null];
/** The models in the store, each `edit`ed as a user does. */
async function open(edit: (id: string) => void, ...ids: Opened[]) {
  const models = await Promise.all(ids.map(async ([id, given], index) => {
    const ifcDataStore = given === null ? null : given && 'entities' in given ? given : await file(given);
    return { ...fixtureModel(id, { idOffset: index * 1_000_000 }), ifcDataStore, schemaVersion: (ifcDataStore?.schemaVersion ?? 'IFC4') as 'IFC2X3' | 'IFC4', maxExpressId: 900_000 };
  }));
  act(() => {
    useViewerStore.setState({ ...fixtureModels(...models), activeModelId: models[0].id, dirtyModels: new Set(), mutationViews: new Map(), undoStacks: new Map(),
      redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(), storeEditors: new Map(), georefMutations: new Map(), editEnabled: true, collabRoomId: null });
    for (const { id, ifcDataStore } of models) if (ifcDataStore) edit(id);
  });
}
const remove = (id: string, entity: number) => assert.equal(useViewerStore.getState().removeEntity(id, entity), true, 'setup: it is deleted');
const deleteProjectA = (id: string) => remove(id, 1);
function view(id: string): MutablePropertyView {
  const made = new MutablePropertyView(null, id);
  useViewerStore.getState().registerMutationView(id, made);
  return made;
}
/** The model of `step` as someone gets it who joined the room it is shared in, and the number there of each record of the file. */
async function joined(fixture?: Fixture) {
  const bytes = step(fixture), doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, [{ modelId: 'owner', name: 'shared.ifc', fileName: 'shared.ifc', store: await parseStep(bytes), isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4', portableStepSource: bytes }],
    new Map([['owner', collab.modelSlotRef('m0')]]));
  const guest = joiner(doc, blobs, 'joined');
  await guest.reconstructor.reconstruct();
  const room = [...guest.store.state().models.values()][0].ifcDataStore!;
  return { doc, room, inRoom: (id: number) => roomSymbolicSource(room)!.ownerIds.get(id)! };
}
const noUnit = (id: string) => {
  view(id).setProperty(12, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
  useViewerStore.getState().bumpMutationVersion();
};

/** What a merge does with models in other units. */
async function chooseUnits(label: string) {
  press([...document.querySelectorAll('[role="combobox"]')].find((node) => node.textContent?.includes('Keep each unit'))!, 'ArrowDown'); await advance(10);
  click([...document.querySelectorAll('[role="option"]')].find((node) => node.textContent?.includes(label))!); await advance(10);
}

/** The bytes of download `index`, without the time of the export. */
const written = async (index: number) => (await blobs[index].text()).replace(/FILE_NAME\([^;]*;/, '');

describe('which warnings are asked about', () => {
  const SEVERAL = [{ message: 'x', code: 'mergeSeveralProjects' as const, params: { projects: 2 } }];
  // `mergeFederated` always comes with the sentence that says what it does to other programs.
  const warning = (code: string, params: Record<string, string> = code === 'mergeFederated' ? { units: 'length, plane angle' } : {}, also = code === 'mergeFederated' ? SEVERAL : undefined): ExportWarning => exportWarnings({
    warnings: [code], warningDetails: [{ message: code, code: code as ExportWarningCode, params: { count: 2, project: '#1', units: 'MASSUNIT', unit: 'm', readIn: 'mm', factor: '0.001', total: 2, ...params }, also }],
  })[0];
  const codes = Object.keys(exportWarningsEn).map((key) => key.slice('exportWarning.'.length)).filter((code) => !code.includes('.'));

  for (const code of codes) {
    const title = ASKED[code as ExportWarningCode];
    it(`${code}: ${title ?? 'no question'}`, async () => {
      render(<ConfirmDialogHost />);
      // On its own, and as a merge quotes it after the name of a model.
      for (const each of [warning(code), warningOfModel('House', warning(code))]) {
        const answer = askBeforeExport([{ name: 'a', models: 'a', warnings: ['A plain line.', each] }], new Map(), resolve, confirmDialog);
        if (!title) { assert.deepEqual(await answer, [['A plain line.', each]]); continue; }
        await askedFor(answer);
        assert.match(question()!.textContent ?? '', new RegExp(`^${title.replace('?', '\\?')}In the exported file:`));
        assert.equal(questionLines().length, 1);
        choose('Export anyway');
        assert.deepEqual(await answer, [['A plain line.']]);
      }
    });
  }

  const asks = async (each: ExportWarning, mapConversion?: MapConversion): Promise<boolean> => {
    let question = false;
    const told = await askBeforeExport([{ name: 'a', models: 'a', warnings: [each] }], new Map(mapConversion && [['a', { mapConversion }]]), resolve, async () => { question = true; return true; });
    assert.deepEqual(told, [question ? [] : [each]], 'in the question or in the message after it');
    return question;
  };

  it('asks about a map unit that cannot be written, not about one the user cleared', async () => {
    for (const unit of ['', ' ']) assert.equal(await asks(warning('georefMapUnit', { unit })), false);
    assert.equal(await asks(warning('georefMapUnit', { unit: 'CUBIT' })), true);
  });

  it('asks about factors that were not written unless all of them are 1, which no factors mean too', async () => {
    for (const code of ['georefPartialFactors', 'georefFactorsOnUnscaled', 'georefScaledUndeclared']) {
      for (const [mapConversion, expected] of [[{ factorX: 1, factorY: 1, factorZ: 1 }, false], [{ factorX: 1 }, false], [{ factorX: 1, factorY: 2, factorZ: 1 }, true], [{ factorX: Number.NaN }, true]] as const) {
        assert.equal(await asks(warning(code), mapConversion), expected, `${code} ${JSON.stringify(mapConversion)}`);
      }
    }
  });

  it('asks about models kept apart only when their units really differ, and about values when only areas or volumes do', async () => {
    const apart = (units: string) => warning('mergeFederated', { units });
    assert.equal(await asks(apart('')), false);
    render(<ConfirmDialogHost />);
    for (const [units, title] of [['length', SIZES], ['plane angle', SIZES], ['area, volume', VALUES]]) {
      const answer = askBeforeExport([{ name: 'a', models: 'a', warnings: [apart(units)] }], new Map(), resolve, confirmDialog);
      await askedFor(answer);
      assert.ok(question()!.textContent?.startsWith(title), units);
      choose('Cancel');
      assert.equal(await answer, null);
    }
  });

  it('asks about merged models whose areas or volumes are not converted, not about units that models only declare', async () => {
    for (const [units, expected] of [['AREAUNIT', true], ['MASSUNIT, VOLUMEUNIT', true], ['MASSUNIT', false], ['FORCEUNIT, THERMODYNAMICTEMPERATUREUNIT', false], ['AREADENSITYUNIT', false]] as const) {
      assert.equal(await asks(warning('mergeUnitsNotConverted', { units })), expected, units);
    }
    render(<ConfirmDialogHost />);
    const answer = askBeforeExport([{ name: 'a', models: 'a', warnings: [warning('mergeUnitsNotConverted', { units: 'AREAUNIT' })] }], new Map(), resolve, confirmDialog);
    await askedFor(answer);
    assert.ok(question()!.textContent?.startsWith(VALUES));
    choose('Cancel');
    await answer;
  });

  it('says of each of them, in every language, that something is or may be wrong', () => {
    const WRONG = {
      en: /wrong|may not|times too small|lost|were not written/,
      de: /falsch|möglicherweise|-mal zu klein|verloren|nicht geschrieben/,
      fr: /fauss|mauvais|peut-être|trop petits|perdue|pas été écrites/,
      it: /errat|sbagliato|potrebbero|troppo piccoli|persa|non sono state scritte/,
      ru: /неверн|не на том|могли|меньше, чем нужно|утрачено|не записаны/,
    };
    for (const [tag, wrong] of Object.entries(WRONG)) {
      setLocale(tag);
      for (const code of [...Object.keys(ASKED), 'mergeUnitsNotConverted']) {
        const line = shownWarning(warning(code));
        assert.match(line, wrong, `${tag} ${code}`);
      }
    }
  });

  it('filters property-only warnings when scope is sizes, and classifies viewer-only IFCX and CityJSON keys (#16117)', async () => {
    let askedCount = 0;
    const silent = await askBeforeExport([{ name: 'a', models: 'a', warnings: ['Plain.', warning('unwrittenUnit')] }], new Map(), resolve, async () => { askedCount++; return true; }, 'sizes');
    assert.equal(askedCount, 0);
    assert.deepEqual(silent, [['Plain.']]);
    const sized = await askBeforeExport([{ name: 'a', models: 'a', warnings: [warning('deletedProjectElements'), warning('unwrittenUnit')] }], new Map(), resolve, async () => { askedCount++; return true; }, 'sizes');
    assert.equal(askedCount, 1);
    assert.deepEqual(sized, [[]]);
    assert.equal(await asks(refusal('exportDialog.ifcxGeoref.notCarried')), false);
    for (const key of ['exportDialog.ifcxGeoref.epsgCode', 'exportDialog.ifcxGeoref.factors', 'notices.export.serverLengthUnitNote', 'exportWarning.cityJson.localFallback'] as const) {
      assert.equal(await asks(refusal(key)), true, key);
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
    assert.match(question()!.textContent ?? '', new RegExp(`^${SIZES.replace('?', '\\?')}In the exported file:IfcProject #1 "A" was deleted.*makes the elements 1000 times too small.*${UNDO}CancelExport anyway$`));
    assert.equal(document.activeElement?.textContent, 'Cancel');
    const list = question()!.querySelector('ul')!;
    assert.equal(list.tabIndex, 0, 'the keyboard reaches the list and can scroll it');
    assert.equal(document.getElementById(list.getAttribute('aria-labelledby') ?? '')?.textContent, 'In the exported file:', 'with a name for screen readers');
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

  it('speaks of Undo also when a newer step is gone: two presses bring the project back', async () => {
    await open(deleteProjectA, ['house.ifc']);
    const { undoStacks, undo } = useViewerStore.getState();
    markGap(undoStacks.get('house.ifc')!.at(-1)!, { reason: 'changed' });
    show();
    click(exportButton()); await asked();
    assert.match(question()!.textContent ?? '', /undo the deletion/);
    choose('Cancel'); await closed();
    act(() => { undo('house.ifc'); undo('house.ifc'); });
    click(exportButton());
    await waitFor(() => downloadedNames().length === 1, 'no file');
    assert.equal(question(), null);
  });

  it('speaks of Undo in a shared model that was joined, where the project has another number than in the file', async () => {
    const { room, inRoom } = await joined();
    assert.notEqual(inRoom(101), 101, 'setup: project B has another number');
    await open(() => {}, ['room', room]);
    act(() => { assert.equal(createStoreAdapter(useViewerStore).removeEntity({ modelId: 'room', expressId: inRoom(101) }), true, 'setup: it is deleted'); });
    show();
    click(exportButton()); await asked();
    assert.match(questionLines()[0], /^IfcProject #101 "B" was deleted/);
    assert.ok(question()!.textContent?.includes(UNDO));
    choose('Cancel'); await closed();
    // The deletion of something that has in the room the number that the project has in the file is another one.
    act(() => useViewerStore.setState(({ undoStacks }) => ({ undoStacks: new Map(undoStacks).set('room', undoStacks.get('room')!.map((step) => ({ ...step, entityId: 101 }))) })));
    click(exportButton()); await asked();
    assert.doesNotMatch(question()!.textContent ?? '', /undo/);
    choose('Cancel'); await closed();
  });

  it('speaks of Undo only for the deleted project of the line, and only in the model the line is about', async () => {
    const drop = (id: string, project: number) => useViewerStore.setState(({ undoStacks }) => ({ undoStacks: new Map(undoStacks).set(id, undoStacks.get(id)!.filter(({ entityId }) => entityId !== project)) }));
    // C has the unit of A, so only B leaves something behind; Undo holds only the deletion of C.
    await open((id) => { remove(id, 101); remove(id, 201); drop(id, 101); }, ['house.ifc', { projects: ['$', '.MILLI.', '$'] }]);
    show();
    click(exportButton()); await asked();
    assert.equal(questionLines().length, 1);
    assert.match(questionLines()[0], /^IfcProject #101 "B"/);
    assert.doesNotMatch(question()!.textContent ?? '', /undo/);
    choose('Cancel'); await closed();
    cleanup();

    // The annex lost a project in the unit of the other one. The third model has no data, is not in the file, and is called like the first.
    await open((id) => { remove(id, 1); }, ['house.ifc'], ['annex.ifc', { projects: ['$', '$'] }], ['ghost.ifc', null]);
    const deletion = useViewerStore.getState().undoStacks.get('house.ifc')!;
    act(() => useViewerStore.setState(({ models, undoStacks }) => ({
      models: new Map(models).set('ghost.ifc', { ...models.get('ghost.ifc')!, name: models.get('house.ifc')!.name }),
      undoStacks: new Map(undoStacks).set('ghost.ifc', deletion).set('house.ifc', []),
    })));
    show();
    await chooseMerged();
    click(exportButton()); await asked();
    assert.match(question()!.textContent ?? '', /IfcProject #1 "A" was deleted/);
    assert.doesNotMatch(question()!.textContent ?? '', /undo/);
    choose('Cancel'); await closed();
    act(() => useViewerStore.setState(({ undoStacks }) => ({ undoStacks: new Map(undoStacks).set('house.ifc', deletion) })));
    click(exportButton()); await asked();
    assert.match(question()!.textContent ?? '', /undo the deletion/);
    choose('Cancel'); await closed();
    assert.deepEqual(downloadedNames(), []);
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

  it('asks about merged models that keep another length unit, but not when the user said the units are the same', async () => {
    await open(() => {}, ['house.ifc', { projects: ['$'] }], ['annex.ifc', { projects: ['.MILLI.'] }]);
    show();
    await chooseMerged();
    click(exportButton());
    await asked();
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?.*other units than the first model \(length\).*sizes or values are wrong.*CancelExport anyway$/);
    choose('Cancel');
    await closed();
    assert.deepEqual(downloadedNames(), []);
    click(exportButton()); await asked(); choose('Export anyway');
    await waitFor(() => downloadedNames().length === 1, 'no file');
    assert.doesNotMatch(shellText(), /other units/);

    await chooseUnits('Assume shared unit');
    click(exportButton());
    await waitFor(() => downloadedNames().length === 2, 'no second file');
    assert.equal(question(), null);
  });
});

describe('Export IFC of models merged into one project', () => {
  const AREA = '#5=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);';
  const property = (type: string) => `#20=IFCPROPERTYSINGLEVALUE('P',$,${type}(500.),$);\n#21=IFCPROPERTYSET('0Set000000000000000001',$,'Pset_P',$,(#20));\n#22=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000001',$,$,$,(#12),#21);`;
  const merge = async (annex: Fixture) => {
    await open(() => {}, ['house.ifc', { projects: ['$'] }], ['annex.ifc', { projects: ['$'], ...annex }]);
    openExportDialog(render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>), 'Export IFC');
    await chooseMerged(); await chooseUnits('Normalize to first model');
    click(exportButton());
  };

  it('asks when areas in another unit are read in the unit of the first model', async () => {
    await merge({ units: [5], more: `${AREA}\n${property('IFCAREAMEASURE')}` });
    await asked();
    assert.match(question()!.textContent ?? '', /^Export with wrong values\?In the exported file:Values may be wrong: 1 model was merged .*: AREAUNIT\./);
    choose('Cancel'); await closed();
    assert.deepEqual(downloadedNames(), []);
  });

  for (const [title, annex, told] of [['only declares another area unit', { units: [5], more: AREA }, null], ['declares another mass unit', { mass: '$' }, /1 warningValues may be wrong: .*: MASSUNIT\./]] as const) {
    it(`asks nothing about a model that ${title}`, async () => {
      await merge(annex);
      await waitFor(() => downloadedNames().length === 1 || question() !== null, 'neither a file nor a question');
      assert.deepEqual(questionLines(), []);
      await waitFor(() => /Success/.test(shellText()), 'no result');
      if (told) assert.match(shellText(), told); else assert.doesNotMatch(shellText(), /AREAUNIT/);
    });
  }
});

describe('factors of a map conversion that are changed while the file is written', () => {
  const MAP = "#20=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#3);\n#21=IFCMAPCONVERSION(#6,#20,1.,2.,3.,$,$,$);";
  const flows = {
    'one model': async () => { openExportDialog(document.body, 'Export IFC'); return () => click(exportButton()); },
    'merged models': async () => { openExportDialog(document.body, 'Export IFC'); await chooseMerged(); return () => click(exportButton()); },
    'Export modified IFC': async () => {
      click([...document.querySelectorAll('button')].find((each) => each.textContent?.includes('Export modified IFC'))!);
      return () => click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((each) => each.textContent?.trim().startsWith('Export'))!);
    },
  };
  for (const [name, flow] of Object.entries(flows)) for (const [from, to] of [[2, 1], [1, 2]]) {
    it(`${name}, from ${from} to ${to}: ${name === 'Export modified IFC' ? 'the file is refused' : 'the question goes by the factors in the file'}`, async () => {
      await open(() => {}, ['house.ifc', { projects: ['$'], more: MAP }], ...(name === 'merged models' ? [['annex.ifc', { projects: ['$'] }] as const] : []));
      const edits = (factor: number): MapConversion => ({ eastings: 5, factorX: factor, factorY: factor, factorZ: factor });
      const set = (mapConversion: MapConversion) => useViewerStore.setState({ georefMutations: new Map([['house.ifc', { mapConversion }]]) });
      // The exporter reads this factor; at that moment the user changes all three.
      let armed = false, changed = false;
      const first = Object.defineProperty(edits(from), 'factorZ', { enumerable: true, get: () => {
        if (armed && !changed) { changed = true; set(edits(to)); }
        return from;
      } });
      act(() => { set(first); });
      render(<TooltipProvider><ExportDialog surface="ribbon" /><ExportChangesButton surface="ribbon" /><ExportChangesWarnings /><ConfirmDialogHost /></TooltipProvider>);
      const start = await flow();
      const error = mock.method(toast, 'error');
      armed = true;
      start();
      await waitFor(() => question() !== null || downloadedNames().length === 1 || error.mock.callCount() > 0, 'neither a question, a file nor a refusal');
      assert.equal(changed, true, 'setup: the factors were changed during the export');
      if (name === 'Export modified IFC') { // Its review tells which factors are not written, so it refuses the file.
        assert.equal(error.mock.calls[0]?.arguments[0], resolve('notices.export.changedMeanwhile'));
        assert.deepEqual([question(), downloadedNames()], [null, []]);
        return;
      }
      assert.equal(question() !== null, from !== 1, questionLines().join());
      if (question()) { assert.match(questionLines()[0], /[Ff]actor/); choose('Cancel'); await closed(); }
      else assert.deepEqual([downloadedNames().length, error.mock.callCount()], [1, 0]);
    });
  }
});

describe('Export modified IFC', () => {
  const button = (label: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.includes(label))!;
  const review = async (container?: HTMLElement) => {
    render(<><TooltipProvider><PortalContainerProvider container={container ?? null}><ExportChangesButton surface="ribbon" /></PortalContainerProvider><ExportChangesWarnings /></TooltipProvider><ConfirmDialogHost /></>);
    await act(async () => { button('Export modified IFC').click(); });
  };
  const confirmReview = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((each) => each.textContent?.trim().startsWith('Export'))!.click();
  const start = async (container?: HTMLElement) => { await review(container); await act(async () => { confirmReview(); }); await asked(0); };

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
    await open((id) => { noUnit(id); remove(id, 112); }, ['annex.ifc']);
    await start();
    assert.equal(questionLines().length, 1);
    assert.match(questionLines()[0], /^The unit "furlong"/);
    choose('Export anyway');
    await waitFor(() => document.querySelector('[role="dialog"] section li') !== null, 'the other warning is not listed');
    assert.equal(downloadedNames().length, 1);
    const told = [...document.querySelectorAll('[role="dialog"] section li')].map((line) => line.textContent ?? '');
    assert.equal(told.length, 1);
    assert.match(told[0], /^Relationship #113/);
  });

  it('asks when the map unit cannot be written, in the window the button is in', async () => {
    await open((id) => useViewerStore.setState({ georefMutations: new Map([[id, { projectedCRS: { name: 'EPSG:2056', mapUnit: 'VENDOR UNIT' }, mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 3 } }]]) }), ['annex.ifc', { projects: ['$'] }]);
    const popup = document.body.appendChild(document.createElement('div'));
    await start(popup);
    assert.ok(popup.contains(question()));
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?.*may be in the wrong place on the map.*VENDOR UNIT/);
    choose('Cancel');
    await waitFor(() => question() === null, 'the question did not close');
    assert.deepEqual(downloadedNames(), []);
    popup.remove();
  });

  it('refuses a file with an edit that was made while it was written and reversed while the question was open', async () => {
    await open(noUnit, ['annex.ifc']);
    const status = (value: string) => useViewerStore.getState().setAttribute('annex.ifc', 12, 'Description', value);
    act(() => { status('reviewed'); });
    const error = mock.method(toast, 'error', () => {});
    await review();
    await act(async () => { confirmReview(); queueMicrotask(() => { status('not reviewed'); }); });
    await waitFor(() => question() !== null || error.mock.callCount() > 0, 'neither a question nor a refusal');
    if (question()) { act(() => { status('reviewed'); }); choose('Export anyway'); await advance(50); }
    assert.deepEqual(downloadedNames(), []);
    assert.equal(error.mock.calls[0]?.arguments[0], resolve('notices.export.changedMeanwhile'));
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

  // The review does not show all of an edit, such as a coordinate or the values in a new property set.
  const MAP = { more: "#20=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#3);\n#21=IFCMAPCONVERSION(#6,#20,1.,2.,3.,$,$,$);\n#30=IFCANNOTATION('0Note00000000000000000',$,'1.00 m',$,'IfcLite:Markup:Measure',$,$);\n#31=IFCBUILDINGSTOREY('0Storey000000000000000',$,'Level',$,$,$,$,$,.ELEMENT.,0.);" };
  const task = { expressId: 0, globalId: 'task', name: 'Cast', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] };
  const schedule = () => useViewerStore.setState({ scheduleData: { hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [], tasks: [task] }, scheduleSourceModelId: 'annex.ifc' });
  const store = () => useViewerStore.getState();
  const eastings = (value: number) => assert.equal(store().setGeorefField('annex.ifc', 'mapConversion', 'eastings', value), null, 'setup: the edit is made');
  const member = (value: number) => assert.ok(store().setProperty('annex.ifc', 12, 'Pset_New', 'B', value, PropertyValueType.Real), 'setup: the edit is made');
  const type = (predefined: string) => assert.ok(store().setEntityType('annex.ifc', 12, 'IfcWall', predefined), 'setup: the type is changed');
  const measure = () => useViewerStore.setState({ measure2DResults: [{ id: 'late', start: { x: 0, y: 0 }, end: { x: 1, y: 0 }, distance: 1 }] });
  const plane = (position = 1) => useViewerStore.setState({ drawing2DPlane: { axis: 'down', position, flipped: false } });
  const unplaned = () => useViewerStore.setState({ drawing2DPlane: null });
  /** The measure in the file was read into the drawing and then deleted there. */
  const deleted = () => { plane(); absorbEmbeddedMarkup('annex.ifc', ['0Note00000000000000000']); };
  const nothing = () => {};
  const unseen: [string, edit: () => void, change: () => void, saved: RegExp][] = [
    ['a coordinate of the map conversion', () => eastings(5), () => eastings(9), /IFCMAPCONVERSION\(#6,#20,5\./],
    ['the name of a new task', schedule, () => store().updateTask('task', { name: 'Pour' }), /IFCTASK\([^;]*'Cast'/],
    ['the way the schedule is written', schedule, () => store().updateTask('task', { name: 'Cast' }), /IFCTASK\([^;]*'Cast'/],
    ['a value in a new property set', () => member(5), () => member(9), /IFCPROPERTYSINGLEVALUE\('B',\$,IFCREAL\(5\./],
    ['the predefined type of a wall', () => type('SHEAR'), () => type('PARTITIONING'), /#12=IFCWALL\([^;]*\.SHEAR\./],
    ['a dimension in the drawing', plane, measure, /IFCWALL/],
    ['the place of the drawing with a dimension', () => { plane(); measure(); }, () => plane(2), /IFCWALL/],
    ['a drawing whose measure in the file was deleted', deleted, unplaned, /^(?![^]*IFCANNOTATION)/],
  ];
  const late = async (edit: () => void, change: () => void, ...models: Opened[]) => {
    await open((id) => { if (id === 'annex.ifc') noUnit(id); }, ...models);
    act(edit);
    const error = mock.method(toast, 'error', nothing);
    await start();
    act(change);
    choose('Export anyway');
    await waitFor(() => error.mock.callCount() + downloadedNames().length > 0, 'neither a refusal nor a file');
    return [error.mock.calls.map((call) => call.arguments[0]), downloadedNames().length];
  };
  for (const [what, edit, change, saved] of unseen) {
    it(`refuses a file when ${what} was changed while the question was open`, async () => {
      assert.deepEqual(await late(edit, change, ['annex.ifc', MAP]), [[resolve('notices.export.changedMeanwhile')], 0]);
    });
    it(`saves a file when ${what} was not changed`, async () => {
      assert.deepEqual(await late(edit, nothing, ['annex.ifc', MAP]), [[], 1]);
      assert.match(await written(0), saved);
    });
  }
  it('saves a file when only a drawing without dimensions was changed while the question was open', async () => {
    assert.deepEqual(await late(plane, () => plane(2), ['annex.ifc', MAP]), [[], 1]);
  });
  it('saves a file when a drawing without dimensions was changed whose measure in the file was deleted', async () => {
    assert.deepEqual(await late(deleted, () => plane(2), ['annex.ifc', MAP]), [[], 1]);
  });
  it('saves a file when an element was only selected while the question was open', async () => {
    const unit = () => assert.equal(store().setGeorefField('annex.ifc', 'projectedCRS', 'mapUnit', 'VENDOR UNIT'), null, 'setup: the edit is made');
    await open(unit, ['annex.ifc', MAP]);
    assert.equal(store().mutationViews.get('annex.ifc'), undefined, 'setup: no other edit');
    const error = mock.method(toast, 'error', nothing);
    await start();
    act(() => { assert.ok(getOrCreateMutationView(useViewerStore, 'annex.ifc')); }); // as the Properties panel does
    choose('Export anyway');
    await waitFor(() => error.mock.callCount() + downloadedNames().length > 0, 'neither a refusal nor a file');
    assert.deepEqual([error.mock.calls.map((call) => call.arguments[0]), downloadedNames().length], [[], 1]);
  });
  // A wall, and a handle that is placed relative to it.
  const HANDLE: Fixture = { at: '#42', more: `#40=IFCCARTESIANPOINT((0.,0.,0.));\n#41=IFCAXIS2PLACEMENT3D(#40,$,$);\n#42=IFCLOCALPLACEMENT($,#41);\n#43=IFCLOCALPLACEMENT(#42,#45);\n#44=IFCCARTESIANPOINT((0.,0.,1.));\n#45=IFCAXIS2PLACEMENT3D(#44,$,$);
#50=IFCBUILDINGELEMENTPROXY('0Handle000000000000000',$,'Handle',$,$,#43,$,$,$);\n#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('0ConHandle000000000000',$,$,$,(#50),#10);` };
  type Vec3 = [number, number, number];
  /** Where the room has the wall, and how far the handle goes with it: the one who shared the model may not take all of a move. */
  interface Placed { move?: Vec3; yaw?: number; handle?: Vec3; /** Both stood there when the wall was brought back: only its own move is noted. */ restored?: true }
  const movedBy: [string, from: Placed, to: Placed, edited: boolean, refused: boolean][] = [
    ['refuses a file when someone else moved a wall', {}, { move: [1, 0, 0] }, true, true],
    ['refuses a file when someone else turned a wall', {}, { yaw: 1 }, true, true],
    ['refuses a file when the handle of a moved wall followed it', { move: [3, 0, 0], handle: [1, 0, 0] }, { move: [3, 0, 0], handle: [2, 0, 0] }, true, true],
    ['refuses a file when the handle of a wall moved without it', { handle: [1, 0, 0] }, { handle: [2, 0, 0] }, true, true],
    ['refuses a file when the handle of a wall that was brought back moved', { move: [3, 0, 0], restored: true }, { move: [3, 0, 0], handle: [0, 0, 0] }, true, true],
    ['saves a file when the handle of a wall that was brought back stayed', { move: [3, 0, 0], restored: true }, { move: [3, 0, 0], handle: [3, 0, 0] }, true, false],
    ['saves a file when nobody moved a wall', { move: [3, 0, 0], handle: [1, 0, 0] }, { move: [3, 0, 0], handle: [1, 0, 0] }, true, false],
    ['saves a file without the model when someone else moved a wall', {}, { move: [1, 0, 0] }, false, false],
  ];
  for (const [what, from, to, edited, refused] of movedBy) {
    it(`${what} in a shared model while the question was open`, async () => {
      const { doc, room, inRoom } = await joined(HANDLE), wall = inRoom(12), handle = inRoom(50), path = pathForEntity(room, wall)!;
      const attempt = beginCollabAttempt('joined');
      attempt.apis = collabAttemptApis(collab);
      collab.setPlacementBaseline(doc, path, { location: [0, 0, 0] }); // as for every shape that is shared
      const place = ({ move = [0, 0, 0], yaw = 0, handle: carried, restored }: Placed) => {
        if (restored) { attempt.placementAppliedLoc.set(1_000_000 + wall, move); return; } // as `mirrorEntityRestore` does
        if (carried) rememberCarry(doc, path, move, yaw, { move: carried, yaw }); // what the one who shared it sends
        reconcilePlacement(attempt, store, useViewerStore.setState, 'room', room, doc, wall, { location: move, refDirection: [Math.cos(yaw), Math.sin(yaw), 0] });
      };
      const shift = (id: number) => store().pendingElementMoves?.get(1_000_000 + id)?.delta.map((value) => value + 0) ?? [0, 0, 0];
      const edit = () => {
        const mesh = (id: number) => ({ expressId: 1_000_000 + id, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] as [number, number, number, number] });
        store().updateModel('room', { geometryResult: buildGeometryResultFromMeshes([mesh(wall), mesh(handle)]) });
        useViewerStore.setState({ collabRoomId: 'joined', collabRoomModels: new Map([['room', collab.modelSlotRef('m0')]]) });
        place(from);
        if (!edited) return;
        assert.ok(getOrCreateMutationView(useViewerStore, 'room'));
        assert.ok(store().setProperty('room', wall, 'Pset_New', 'A', 'x', PropertyValueType.Label), 'setup: the edit is made');
      };
      const result = await late(edit, () => place(to), ['annex.ifc'], ['room', room]);
      const before = from.restored ? from.move! : [0, 0, 0], since = (at: Vec3 = [0, 0, 0]) => at.map((value, axis) => value - before[axis]);
      assert.deepEqual([shift(wall), shift(handle)], [since(to.move), since(to.handle ?? to.move)], 'setup: both stand where the room has them');
      assert.deepEqual(result, [refused ? [resolve('notices.export.changedMeanwhile')] : [], refused ? 0 : 1]);
    });
  }
  it('saves a file when the drawing of another model was changed while the question was open', async () => {
    assert.deepEqual(await late(plane, measure, ['house.ifc'], ['annex.ifc']), [[], 1]);
  });
});

describe('an ordinary save', () => {
  const ROOT = new URL('../../../../../', import.meta.url);
  const MODELS = {
    wall2x3: 'rust/processing/tests/fixtures/issue_8156_wall_43810.ifc', slab2x3: 'rust/processing/tests/fixtures/issue_8190_slab_12381.ifc', walls2x3: 'rust/processing/tests/fixtures/walls_14980/issue_098.ifc',
    post2x3: 'rust/processing/tests/fixtures/touching_opening_post_1401204.ifc',
    wall: 'apps/viewer/public/samples/hello-wall.ifc', building: 'apps/viewer/public/samples/building-architecture.ifc', bridge: 'apps/viewer/public/samples/infra-bridge.ifc',
  };
  const load = async (name: keyof typeof MODELS) => parseStep(await fileBytes(new URL(MODELS[name], ROOT)));
  const edit = (id: string) => {
    const { byType } = useViewerStore.getState().models.get(id)!.ifcDataStore!.entityIndex;
    const [element] = ['IFCWALLSTANDARDCASE', 'IFCWALL', 'IFCSLAB', 'IFCCOLUMN', 'IFCBEAM', 'IFCMEMBER', 'IFCBUILDINGELEMENTPROXY'].flatMap((type) => byType.get(type) ?? []);
    assert.ok(element, 'setup: an element to edit');
    view(id);
    assert.ok(useViewerStore.getState().setProperty(id, element, 'Pset_Site', 'Checked', 'yes', PropertyValueType.Label), 'setup: the edit is made');
  };
  /** Every line of a question that should not be there, so that a failure says why it was asked. */
  const saved = async (count: number) => {
    await waitFor(() => downloadedNames().length === count || question() !== null || /Error/.test(shellText()), 'neither a file nor a question');
    assert.deepEqual(questionLines(), []);
    assert.equal(downloadedNames().length, count, shellText());
  };

  for (const name of Object.keys(MODELS) as (keyof typeof MODELS)[]) {
    it(`asks nothing for one model with an edit: ${name}`, async () => {
      await open(edit, [`${name}.ifc`, await load(name)]);
      openExportDialog(render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>), 'Export IFC');
      click(exportButton());
      await saved(1);
    });
  }

  for (const [title, mode, ...names] of [
    ['two IFC2X3 models in metres', null, 'slab2x3', 'walls2x3'], ['two IFC2X3 models in millimetres', null, 'wall2x3', 'post2x3'],
    ['an IFC4 and an IFC2X3 model in metres', null, 'wall', 'slab2x3'], ['two georeferenced models', null, 'building', 'bridge'],
    ['two IFC2X3 models, one of them converted to metres', 'Normalize to first model', 'walls2x3', 'wall2x3'],
  ] as [string, string | null, ...(keyof typeof MODELS)[]][]) {
    it(`asks nothing for a merge of ${title}`, async () => {
      await open(edit, ...await Promise.all(names.map(async (name, index) => [`${name}-${index}.ifc`, await load(name)] as const)));
      openExportDialog(render(<><ExportDialog surface="ribbon" /><ConfirmDialogHost /></>), 'Export IFC');
      await chooseMerged();
      if (mode) await chooseUnits(mode);
      click(exportButton());
      await saved(1);
    });
  }

  it('asks nothing for Export modified IFC with several models', async () => {
    await open(edit, ['a.ifc', await load('wall2x3')], ['b.ifc', await load('building')], ['c.ifc', await load('wall')]);
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /><ExportChangesWarnings /><ConfirmDialogHost /></TooltipProvider>);
    await act(async () => { [...document.querySelectorAll('button')].find((each) => each.textContent?.includes('Export modified IFC'))!.click(); });
    const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((each) => each.textContent?.trim().startsWith('Export'));
    await waitFor(() => confirm() !== undefined, `no review: ${document.body.textContent}`);
    await act(async () => { confirm()!.click(); });
    await saved(1);
  });
});
