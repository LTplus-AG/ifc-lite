/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14717: a changes-only IFCX file holds the elements with an edit still in effect. The mutation view's history
 * keeps undone edits, so the export dialog and the assistant operation both have to leave them out.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, OTHER, parseStep, seed, viewerHost } from '@/test/agent-tools-fixture';
import { registerLocale, resolve, resolveEnglish, setLocale } from '@/i18n/registry.js';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { readArtifact } from '@/lib/agent-tools/operations/artifacts';
import { resetFeaturesForTest } from '@/lib/features';
import { useViewerStore } from '@/store';
import { activeChangesJsonMutations, changedEntityIds } from './export-changes-json.js';
import { ExportDialog } from './ExportDialog.js';

const WALL_A = 50, WALL_B = 51;
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('walls.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);
#40=IFCBUILDINGSTOREY('2hQBAVPOr5VxhS3Jl0O47h',$,'L0',$,$,$,$,$,.ELEMENT.,0.);
#50=IFCWALL('1wall00000000000000000',$,'Wall A',$,$,$,$,$,.SOLIDWALL.);
#51=IFCWALL('2wall00000000000000000',$,'Wall B',$,$,$,$,$,.SOLIDWALL.);
#70=IFCRELAGGREGATES('0kTvXnbbzCWw8lcMd1dR4o',$,$,$,#1,(#40));
#71=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cont00000000000000000',$,$,$,(#50,#51),#40);
ENDSEC;
END-ISO-10303-21;
`;
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
let written: Blob[] = [];

beforeEach(async () => {
  resetFeaturesForTest();
  written = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
  seed([model('A', await parseStep(new TextEncoder().encode(SOURCE)), { schemaVersion: 'IFC5' })]);
});
afterEach(() => {
  cleanup();
  clearDownloads();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
  resetFeaturesForTest();
});

/** The walls among the nodes of an IFCX file. */
function wallsIn(text: string): string[] {
  const nodes = JSON.stringify((JSON.parse(text) as { data: unknown[] }).data);
  return ['Wall A', 'Wall B'].filter(name => nodes.includes(name));
}

/** What one changes-only export did: the walls in its file, or the refusal it showed. */
type Outcome = string[] | string;
/** The text of the last file, or of the last refusal. */
let last = '';

async function exportFromDialog(): Promise<Outcome> {
  written = []; clearDownloads();
  render(<ExportDialog surface="ribbon" initialChangesOnly />);
  const button = (label: string): HTMLButtonElement => {
    const found = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
    assert.ok(found, `the button "${label}" renders`);
    return found;
  };
  click(button(resolve('exportDialog.trigger')));
  const run = button(resolve('exportDialog.exportButton'));
  assert.equal(run.disabled, false);
  click(run);
  const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
  const refusal = resolve('exportChangesReviewDialog.noPendingChanges');
  await waitFor(() => shell().includes(resolve('exportDialog.resultSuccessTitle')) || shell().includes(refusal),
    'the dialog showed neither a success nor the refusal');
  const refused = shell().includes(refusal);
  last = shell();
  cleanup();
  if (refused) {
    assert.deepEqual(downloadedNames(), [], 'a refused export downloads nothing');
    return 'no pending changes';
  }
  assert.match(downloadedNames()[0], /_changes\.ifcx$/);
  last = await written[0].text();
  return wallsIn(last);
}

async function exportFromAssistant(): Promise<Outcome> {
  const host = viewerHost();
  const result = await dispatchMainViewerTool(host, 'viewer_operation_execute', { model_id: 'A', operation_id: 'exports.modelIfcx', input: {
    changes_only: true, include_geometry: false, apply_mutations: true, visible_only: false, only_known_properties: false } }, { canEdit: () => true });
  if (result.isError) {
    assert.match(result.text, /no pending changes/);
    last = result.text;
    return 'no pending changes';
  }
  const { artifact } = (result.structured as { result: { artifact: { artifact_id: string } } }).result;
  const read = await readArtifact(host, artifact.artifact_id, 0, 65536);
  assert.equal(read.next_offset, null);
  last = Buffer.from(read.data, 'base64').toString('utf8');
  return wallsIn(last);
}

const store = () => useViewerStore.getState();
const step = (change: () => unknown): void => act(() => { change(); });
const editWall = (wall: number, property = 'Code'): void => step(() => store().setProperty('A', wall, 'Pset_Test', property, 'x'));
const undo = (): void => step(() => store().undo('A'));

for (const [surface, run] of [['export dialog', exportFromDialog], ['assistant operation', exportFromAssistant]] as const) {
  describe(`changes-only IFCX export from the ${surface} (#14717)`, () => {
    it('refuses when nothing was edited', async () => {
      assert.equal(await run(), 'no pending changes');
    });

    it('writes georeferencing that is the only edit, and says why when IFCX cannot hold it (#14805)', async () => {
      step(() => {
        store().setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }]);
        store().setGeorefFields('A', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }]);
      });
      assert.deepEqual(await run(), []);
      const { data } = JSON.parse(last) as { data: Array<{ path: string; attributes: Record<string, object> }> };
      assert.deepEqual(data.map(node => node.path), ['0proj00000000000000000']);
      assert.partialDeepStrictEqual(data[0].attributes['ifclite::georeference::v1'], { IfcMapConversion: { Eastings: 2600000 } });
      step(() => store().setGeorefField('A', 'projectedCRS', 'name', 'LV95'));
      assert.equal(await run(), 'no pending changes');
      assert.ok(last.includes(resolve('exportDialog.ifcxGeoref.epsgCode')), last);
    });

    it('leaves out an element whose edit was undone', async () => {
      editWall(WALL_A);
      editWall(WALL_B);
      assert.deepEqual(await run(), ['Wall A', 'Wall B']);
      undo();
      assert.deepEqual(await run(), ['Wall A']);
    });

    it('refuses when every edit was undone, and exports again after redo', async () => {
      editWall(WALL_A);
      editWall(WALL_B);
      undo();
      undo();
      assert.equal(await run(), 'no pending changes');
      step(() => store().redo('A'));
      assert.deepEqual(await run(), ['Wall A']);
    });

    it('keeps an edit that was undone and redone after the history was cleared', async () => {
      editWall(WALL_A);
      editWall(WALL_B);
      undo();
      undo();
      step(() => store().redo('A'));
      // A cost relationship edit clears the undo history of the model.
      step(() => store().markCostRelationshipMutation('A'));
      assert.equal(store().undoStacks.get('A')?.length, 0);
      assert.deepEqual(await run(), ['Wall A']);
    });

    it('leaves out an undone edit when a new edit discards its redo', async () => {
      editWall(WALL_A);
      undo();
      editWall(WALL_B);
      assert.deepEqual(await run(), ['Wall B']);
    });

    it('keeps an element of which only one of two edits was undone', async () => {
      editWall(WALL_B);
      editWall(WALL_B, 'Status');
      undo();
      assert.deepEqual(await run(), ['Wall B']);
    });
  });
}

it('counts an added and a deleted element only while the edit is in effect (#14717)', async () => {
  // A file with units, a context and placements, so that an element can be added to it.
  seed([model('A', await parseStep(new TextEncoder().encode(OTHER)))]);
  /** Whether `id` is in both changes-only exports. */
  const changed = (id: number): boolean => {
    const view = store().mutationViews.get('A')!;
    const inIfcx = changedEntityIds('A', view, useViewerStore).has(id);
    assert.equal(activeChangesJsonMutations('A', view.getMutations(), useViewerStore).some(({ entityId }) => entityId === id), inIfcx);
    return inIfcx;
  };
  const through = (id: number): boolean[] => (['undo', 'redo', 'undo', 'redo'] as const).map(direction => {
    step(() => store()[direction]('A'));
    return changed(id);
  });
  step(() => assert.equal(store().removeEntity('A', WALL_A), true));
  assert.equal(changed(WALL_A), true);
  assert.deepEqual(through(WALL_A), [false, true, false, true]);
  step(() => store().markCostRelationshipMutation('A'));
  assert.equal(changed(WALL_A), true, 'a deleted element of the file stays a change without its command');
  let column = 0;
  step(() => {
    const added = store().addColumn('A', 40, { Position: [1, 1, 0], Width: 0.3, Depth: 0.4, Height: 3 });
    assert.ok('expressId' in added, JSON.stringify(added));
    column = added.expressId;
  });
  assert.equal(changed(column), true);
  assert.deepEqual(through(column), [false, true, false, true]);
  // Added and deleted: never in the file, so no change, whether or not Undo and Redo were used.
  step(() => assert.equal(store().removeEntity('A', column), true));
  assert.equal(changed(column), false);
  assert.deepEqual(through(column), [true, false, true, false]);
  step(() => store().markCostRelationshipMutation('A'));
  assert.equal(changed(column), false);
});

it('keeps the deletion of an element of the file whose type was changed (#14717)', async () => {
  const view = store().mutationViews.get('A')!;
  view.createEntity('IFCWALL', []);
  step(() => store().setEntityType('A', WALL_A, 'IfcColumn'));
  step(() => assert.equal(store().removeEntity('A', WALL_A), true));
  const counted = () => [changedEntityIds('A', view, useViewerStore).has(WALL_A),
    activeChangesJsonMutations('A', view.getMutations(), useViewerStore).some(({ type, entityId }) => type === 'DELETE_ENTITY' && entityId === WALL_A)];
  assert.deepEqual(counted(), [true, true]);
  step(() => store().markCostRelationshipMutation('A'));
  assert.deepEqual(counted(), [true, true]);
});

describe('schedule and georeferencing edits in exports.modelIfcx (#14804)', () => {
  const SCHEDULE_NOTE = resolve('notices.export.scheduleNotInIfcx');
  const addScheduleTask = (): void => step(() => useViewerStore.setState({
    scheduleIsEdited: true,
    scheduleSourceModelId: 'A',
    scheduleData: {
      hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [],
      tasks: [{ expressId: 0, globalId: 'gen-task-1', name: 'Pour slab', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }],
    },
  }));
  const runIfcx = (overrides: Partial<{ changes_only: boolean; apply_mutations: boolean; include_geometry: boolean }> = {}) =>
    dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
      model_id: 'A',
      operation_id: 'exports.modelIfcx',
      input: {
        changes_only: false,
        include_geometry: false,
        apply_mutations: true,
        visible_only: false,
        only_known_properties: false,
        ...overrides,
      },
    }, { canEdit: () => true });

  it('changes_only refuses with the schedule reason when only a schedule edit is pending', async () => {
    addScheduleTask();
    const res = await runIfcx({ changes_only: true });
    assert.equal(res.isError, true, res.text);
    assert.ok(res.text.includes('no pending changes'), res.text);
    assert.ok(res.text.includes(SCHEDULE_NOTE), res.text);
  });

  it('changes_only beside a wall edit succeeds and reports schedule_refused in diagnostics_json', async () => {
    addScheduleTask();
    editWall(WALL_A);
    const res = await runIfcx({ changes_only: true });
    assert.equal(res.isError, false, res.text);
    const { diagnostics_json } = (res.structured as { result: { diagnostics_json: string } }).result;
    assert.equal(JSON.parse(diagnostics_json).schedule_refused, SCHEDULE_NOTE);
  });

  it('full export reports schedule_refused when apply_mutations is true and null when false', async () => {
    addScheduleTask();
    const applied = await runIfcx({ changes_only: false, apply_mutations: true });
    assert.equal(applied.isError, false, applied.text);
    const appliedDiag = JSON.parse((applied.structured as { result: { diagnostics_json: string } }).result.diagnostics_json);
    assert.equal(appliedDiag.schedule_refused, SCHEDULE_NOTE);

    const unapplied = await runIfcx({ changes_only: false, apply_mutations: false });
    assert.equal(unapplied.isError, false, unapplied.text);
    const unappliedDiag = JSON.parse((unapplied.structured as { result: { diagnostics_json: string } }).result.diagnostics_json);
    assert.equal(unappliedDiag.schedule_refused, null);
  });

  it('full export reports unwritable georeferencing edits in diagnostics_json (#14804, #14805)', async () => {
    step(() => store().setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'LV95' }]));
    const res = await runIfcx({ changes_only: false, apply_mutations: true });
    assert.equal(res.isError, false, res.text);
    const diag = JSON.parse((res.structured as { result: { diagnostics_json: string } }).result.diagnostics_json) as {
      georeferencingLeftOut: Array<{ reason: string }>;
      schedule_refused: string | null;
    };
    assert.equal(diag.georeferencingLeftOut.some((item) => item.reason === 'epsgCode'), true, JSON.stringify(diag.georeferencingLeftOut));
    assert.equal(diag.schedule_refused, null);
  });

  it('exports.changesJson reports schedule_refused in diagnostics_json when a schedule edit is pending (#14804)', async () => {
    seed([model('A', await parseStep(new TextEncoder().encode(SOURCE)), { schemaVersion: 'IFC4' })]);
    addScheduleTask();
    const res = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
      operation_id: 'exports.changesJson',
      input: { target_model_id: 'A' },
    }, { canEdit: () => true });
    assert.equal(res.isError, false, res.text);
    const diag = JSON.parse((res.structured as { result: { diagnostics_json: string } }).result.diagnostics_json) as {
      mutations: number;
      schedule_refused: string | null;
    };
    assert.equal(diag.mutations, 0);
    assert.equal(diag.schedule_refused, resolve('notices.export.scheduleNotInChangesJson'));
  });

  it('unowned schedule with two IFC5 models reports schedule_refused only on the first model in exports.modelIfcx (#14804)', async () => {
    const bytes = new TextEncoder().encode(SOURCE);
    seed([
      model('A', await parseStep(bytes), { schemaVersion: 'IFC5' }),
      model('B', await parseStep(bytes), { schemaVersion: 'IFC5' }),
    ]);
    step(() => useViewerStore.setState({
      scheduleIsEdited: true,
      scheduleSourceModelId: null,
      scheduleData: {
        hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [],
        tasks: [{ expressId: 0, globalId: 'gen-task-1', name: 'Pour slab', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }],
      },
    }));
    const runFor = (modelId: 'A' | 'B', changesOnly: boolean) => dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
      model_id: modelId,
      operation_id: 'exports.modelIfcx',
      input: { changes_only: changesOnly, include_geometry: false, apply_mutations: true, visible_only: false, only_known_properties: false },
    }, { canEdit: () => true });

    const aRefused = await runFor('A', true);
    assert.equal(aRefused.isError, true, aRefused.text);
    assert.ok(aRefused.text.includes(SCHEDULE_NOTE), aRefused.text);
    const aFull = await runFor('A', false);
    assert.equal(aFull.isError, false, aFull.text);
    assert.equal(JSON.parse((aFull.structured as { result: { diagnostics_json: string } }).result.diagnostics_json).schedule_refused, SCHEDULE_NOTE);

    const bRefused = await runFor('B', true);
    assert.equal(bRefused.isError, true, bRefused.text);
    assert.equal(bRefused.text.includes(SCHEDULE_NOTE), false, bRefused.text);
    const bFull = await runFor('B', false);
    assert.equal(bFull.isError, false, bFull.text);
    assert.equal(JSON.parse((bFull.structured as { result: { diagnostics_json: string } }).result.diagnostics_json).schedule_refused, null);
  });

  it('returns English schedule_refused in exports.modelIfcx and exports.changesJson when German locale is active (#14804, #14777)', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    const ifcxEnglish = resolveEnglish('notices.export.scheduleNotInIfcx');
    const jsonEnglish = resolveEnglish('notices.export.scheduleNotInChangesJson');
    try {
      addScheduleTask();
      setLocale('de');

      const refused = await runIfcx({ changes_only: true });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(ifcxEnglish), refused.text);
      assert.doesNotMatch(refused.text, /Terminplan/);

      const full = await runIfcx({ changes_only: false, apply_mutations: true });
      assert.equal(full.isError, false, full.text);
      const fullDiag = JSON.parse((full.structured as { result: { diagnostics_json: string } }).result.diagnostics_json) as { schedule_refused: string | null };
      assert.equal(fullDiag.schedule_refused, ifcxEnglish);

      seed([model('A', await parseStep(new TextEncoder().encode(SOURCE)), { schemaVersion: 'IFC4' })]);
      addScheduleTask();
      const jsonRes = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
        operation_id: 'exports.changesJson',
        input: { target_model_id: 'A' },
      }, { canEdit: () => true });
      assert.equal(jsonRes.isError, false, jsonRes.text);
      const jsonDiag = JSON.parse((jsonRes.structured as { result: { diagnostics_json: string } }).result.diagnostics_json) as { schedule_refused: string | null };
      assert.equal(jsonDiag.schedule_refused, jsonEnglish);
    } finally {
      setLocale('en');
    }
  });
});
