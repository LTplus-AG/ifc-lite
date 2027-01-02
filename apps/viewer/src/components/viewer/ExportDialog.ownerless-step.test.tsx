/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14804. Reopen both STEP downloads beside a real native IFCX model.
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, extractScheduleOnDemand } from '@ifc-lite/parser';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, parseOther, parseStep, seed } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry';
import { resetFeaturesForTest } from '@/lib/features';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { ExportDialog } from './ExportDialog';
import { ExportChangesButton } from './ExportChangesButton';
import { exportButton, openExportDialog, shellText } from './export-dialog-scope.test-support';

const initial = useViewerStore.getState();
const createURL = URL.createObjectURL;
const files: Blob[] = [];
const task = 'Pour slab 14804';
const taskId = '0GEN000000000000014804';
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const source = JSON.stringify({
  header: { id: 'house', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
  imports: [], schemas: {},
  data: [
    { path: 'proj-1', children: { Storey: 'storey-1' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' }, 'bsi::ifc::prop::Name': 'House' } },
    { path: 'storey-1', children: { Wall: 'wall-a' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' }, 'bsi::ifc::prop::Name': 'L0' } },
    { path: 'wall-a', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'Wall A' } },
  ],
});

async function nativeModel() {
  const buffer = bytes(source);
  const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
  assert.equal(store.getEntitiesByType?.('IfcWall').length, 1);
  return model('A', store, { name: 'A.ifcx', schemaVersion: 'IFC5' });
}

beforeEach(() => {
  resetFeaturesForTest();
  URL.createObjectURL = (blob) => {
    assert.ok('text' in blob);
    files.push(blob);
    return createURL(blob);
  };
});
afterEach(() => {
  cleanup();
  clearDownloads();
  files.length = 0;
  URL.createObjectURL = createURL;
  getToasts().forEach(item => dismiss(item.id));
  useViewerStore.setState(initial);
  resetFeaturesForTest();
});

function generated() {
  useViewerStore.setState({
    scheduleSourceModelId: null, scheduleIsEdited: false,
    scheduleData: { hasSchedule: true, workSchedules: [], workCalendars: [], sequences: [],
      tasks: [{ expressId: 0, globalId: taskId, name: task, isMilestone: false, childGlobalIds: [],
        productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }] },
  });
}

async function fullDialog() {
  openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
  const label = [...document.querySelectorAll('label')].find(
    el => el.textContent?.trim() === resolve('exportDialog.applyMutationsLabel'));
  assert.equal(label?.parentElement?.querySelector('[role="switch"]')?.getAttribute('aria-checked'), 'true');
  const before = shellText();
  const button = exportButton();
  assert.equal(button.disabled, false);
  click(button);
  await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'no full export result');
  assert.equal(downloadedNames().length, 1);
  assert.equal(files.length, 1);
  return { before, after: shellText(), text: await files[0].text() };
}

async function modified() {
  const ui = render(<ExportChangesButton surface="ribbon" />);
  const opener = [...ui.querySelectorAll('button')].find(b => b.textContent?.trim().startsWith(resolve('exportChangesButton.buttonLabel')));
  assert.ok(opener);
  const label = opener.textContent?.trim() ?? '';
  click(opener);
  const before = shellText();
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')]
    .find(b => b.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'));
  assert.ok(confirm);
  if (confirm.disabled) {
    assert.equal(files.length, 0);
    assert.equal(downloadedNames().length, 0);
    return { before, label, text: null };
  }
  click(confirm);
  await waitFor(() => downloadedNames().length === 1 && getToasts().length > 0, 'no modified file or notice');
  assert.equal(files.length, 1);
  return { before, label, text: await files[0].text() };
}

// The review explicitly counts a schedule change even when it does not list
// individual edits. Exclude only that exact count label from the warning scan.
const countLabel = resolve('exportChangesReviewDialog.unitemizedNote', { count: 1 });
const omission = /schedule[^.]*?(?:not |cannot|left out|omitted|skipped|no owner)|(?:not |cannot|left out|omitted|skipped|unowned)[^.]*?schedule/gi;
const omissions = (text: string) => text.replace(countLabel, '').match(omission)?.length ?? 0;

for (const surface of ['modified', 'dialog']) {
  it('#14804 IFC4 B with native IFC5 A, ownerless task via ' + surface, async () => {
    const original = await parseOther();
    assert.equal(extractScheduleOnDemand(original).tasks.length, 0);
    seed([model('B', original, { schemaVersion: 'IFC4', idOffset: 1_000_000 }), await nativeModel()]);
    generated();
    assert.equal(useViewerStore.getState().activeModelId, 'B');
    const result = surface === 'dialog' ? await fullDialog() : await modified();
    const preview = omissions(result.before);
    const toasts = getToasts();
    assert.equal(useViewerStore.getState().scheduleSourceModelId, null, 'export must not assign an owner in the store');
    if (result.text === null) {
      assert.ok(preview > 0, 'unexplained disabled export');
      assert.doesNotMatch(result.label, /\d/);
      console.log('STEP14804', JSON.stringify({ surface, refused: true, preview }));
      assert.fail('the chosen IFC4 target can write the generated task');
    }
    assert.match(downloadedNames()[0], /[.]ifc$/i);
    const reopened = await parseStep(new TextEncoder().encode(result.text));
    assert.equal(reopened.schemaVersion, 'IFC4');
    assert.equal(reopened.entities.getName(50), 'Other wall', 'expected the original B wall');
    const names = extractScheduleOnDemand(reopened).tasks.map(t => t.name);
    const after = 'after' in result ? result.after : '';
    const reported = omissions(after) > preview
      || toasts.some(t => omissions(t.message) > 0);
    console.log('STEP14804', JSON.stringify({ surface, names, preview, reported,
      countShown: /been modified/.test(result.before), toasts: toasts.map(t => [t.type, t.message]) }));
    if (names.length === 0) {
      assert.doesNotMatch(result.text, /=\s*IFCTASK\s*\(/i, 'task record failed to reparse');
      assert.ok(preview > 0, 'no advance warning for the omitted task');
      assert.ok(reported, 'no omission warning in the result');
      assert.doesNotMatch(result.before, /been modified/);
      assert.ok(!toasts.some(t => t.type === 'success' || /[(][1-9]\d* changes?[)]/.test(t.message)));
      if ('label' in result) assert.doesNotMatch(result.label, /\d/);
      assert.fail('the file should contain the generated task');
    } else {
      assert.deepEqual(names, [task]);
      assert.equal(preview, 0, 'preview wrongly promises omission');
      assert.equal(reported, false, 'result wrongly reports omission');
      if ('label' in result) {
        assert.ok(result.before.includes(countLabel), result.before);
        assert.match(result.label, /1$/);
        assert.ok(toasts.some(t => /Exported B[.]ifc [(]1 change[)]/.test(t.message)));
      } else {
        assert.match(result.before, /1 entity has been modified/);
        assert.ok(toasts.some(t => /[(]1 modified[)]/.test(t.message)), 'STEP summary must count the task');
      }
    }
  });
}
