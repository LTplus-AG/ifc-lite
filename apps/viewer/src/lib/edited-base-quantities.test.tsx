/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Update quantities of edited elements" (#9026 item 20 follow-up) on a LOADED
 * element: a wall authored, exported and reopened, so its `Qto_WallBaseQuantities`
 * comes from the file. Resized with the store action the inspector commits
 * with, read on the Quantities tab, undone, and exported again, with the
 * setting off (the file's values stay) and on (they follow the geometry).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { QuantityType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel';
import { commitElementSize } from '@/lib/element-size-commit';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';
import { configureMutationView } from '@/utils/configureMutationView';
import { applyEditedQuantityRefresh } from '@/hooks/useEditedQuantityRefresh';
import {
  EDITED_QUANTITY_REFRESH_STORAGE_KEY,
  isEditedQuantityRefreshEnabled,
  reloadEditedQuantityRefreshForTests,
} from '@/lib/quantities/edited-quantity-refresh';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, render, settle as settleEdit } from '@/test/render.js';

const s = () => useViewerStore.getState();
const WALL = 'Qto_WallBaseQuantities';
const dataStore = () => s().models.get(MODEL_ID)!.ifcDataStore as IfcDataStore;
const view = () => s().mutationViews.get(MODEL_ID)!;
const quantities = (id: number): Record<string, number> =>
  Object.fromEntries(view().getQuantitiesForEntity(id).find((q) => q.name === WALL)?.quantities.map((q) => [q.name, q.value]) ?? []);
const exportText = () => new TextDecoder().decode(new StepExporter(dataStore(), view()).export({ schema: 'IFC4', applyMutations: true }).content);
async function fileQuantities(text: string, id: number): Promise<Record<string, number>> {
  const reopened = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const sets = extractQuantitiesOnDemand(reopened, id).filter((q) => q.name === WALL);
  assert.equal(sets.length, 1, `the file has one ${WALL}`);
  return Object.fromEntries(sets[0].quantities.map((q) => [q.name, q.value]));
}
const resize = (id: number, height: number) =>
  assert.equal(commitElementSize(useViewerStore, MODEL_ID, id, { kind: 'wall', height }).ok, true);

/** The authored wall as a file: author 8 x 0.2 x 3 m, export, and load the export. */
let loadedFile = '';
let wallId = 0;
async function loadAuthoredWall(): Promise<void> {
  if (!loadedFile) {
    configureMutationView(await seedModelingSession(), dataStore());
    assert.equal(s().enterModelWorkspace(), true);
    const made = s().addWall(MODEL_ID, STOREY, { Start: [0, 6, 0], End: [8, 6, 0], Thickness: 0.2, Height: 3 });
    assert.ok('expressId' in made);
    wallId = made.expressId;
    loadedFile = exportText();
    s().exitModelWorkspace();
  }
  configureMutationView(await seedModelingSession({ step: loadedFile }), dataStore());
  assert.equal(s().enterModelWorkspace(), true);
  assert.ok(!view().getNewEntity(wallId), 'the wall is the file\'s now');
}

let restoreRemesh: () => void;
beforeEach(async () => {
  localStorage.removeItem(EDITED_QUANTITY_REFRESH_STORAGE_KEY);
  reloadEditedQuantityRefreshForTests();
  restoreRemesh = setRequestRemesh(() => {});
  await loadAuthoredWall();
});
afterEach(() => {
  cleanup();
  s().exitModelWorkspace();
  restoreRemesh();
  applyEditedQuantityRefresh(false);
});

describe('the setting', () => {
  it('is off by default and remembered in this browser', () => {
    assert.equal(isEditedQuantityRefreshEnabled(), false);
    applyEditedQuantityRefresh(true);
    assert.equal(localStorage.getItem(EDITED_QUANTITY_REFRESH_STORAGE_KEY), 'true');
    reloadEditedQuantityRefreshForTests();
    assert.equal(isEditedQuantityRefreshEnabled(), true, 'a fresh page load reads it back');
  });

  it('turning it on writes nothing to the overlay or its history', () => {
    const before = view().getMutations().length;
    applyEditedQuantityRefresh(true);
    assert.equal(view().getMutations().length, before);
  });
});

describe('a loaded wall, resized', () => {
  it('off: the tab and the export keep the file\'s values (as before this setting)', async () => {
    const file = quantities(wallId);
    assert.equal(file.Height, 3);
    resize(wallId, 4);
    assert.deepEqual(quantities(wallId), file);
    assert.deepEqual(await fileQuantities(exportText(), wallId), file);
  });

  it('on: the tab and the export follow the geometry', async () => {
    applyEditedQuantityRefresh(true);
    resize(wallId, 4);
    const tab = quantities(wallId);
    assert.deepEqual([tab.Height, tab.GrossSideArea, tab.GrossVolume], [4, 32, 6.4]);
    assert.deepEqual(await fileQuantities(exportText(), wallId), tab);
  });

  it('on, unedited: nothing is refreshed and the export carries the file\'s set as it was', async () => {
    applyEditedQuantityRefresh(true);
    const tab = quantities(wallId);
    assert.equal(tab.Height, 3);
    const body = (text: string) => text.slice(text.indexOf('DATA;'));
    const on = exportText();
    applyEditedQuantityRefresh(false);
    assert.equal(body(on), body(exportText()), 'an unedited file exports the same with the setting on or off');
  });

  it('turning it on after the edit refreshes, and off again restores the file\'s values', () => {
    const file = quantities(wallId);
    resize(wallId, 4);
    applyEditedQuantityRefresh(true);
    assert.equal(quantities(wallId).Height, 4);
    applyEditedQuantityRefresh(false);
    assert.deepEqual(quantities(wallId), file);
  });

  it('undo and redo move the refresh with the geometry', () => {
    applyEditedQuantityRefresh(true);
    const file = quantities(wallId);
    resize(wallId, 4);
    assert.equal(quantities(wallId).GrossVolume, 6.4);
    s().undo(MODEL_ID);
    assert.deepEqual(quantities(wallId), file);
    s().redo(MODEL_ID);
    assert.equal(quantities(wallId).GrossVolume, 6.4);
  });

  it('a person\'s own edit of a quantity wins over the refresh, in the tab and the file', async () => {
    applyEditedQuantityRefresh(true);
    resize(wallId, 4);
    act(() => { s().setQuantity(MODEL_ID, wallId, WALL, 'Height', 9, QuantityType.Length); });
    assert.equal(quantities(wallId).Height, 9);
    assert.equal(quantities(wallId).GrossVolume, 6.4, 'the rest still follows the geometry');
    assert.equal((await fileQuantities(exportText(), wallId)).Height, 9);
  });

  it('a person\'s deletion of the set wins over the refresh', async () => {
    applyEditedQuantityRefresh(true);
    resize(wallId, 4);
    view().deleteQuantitySet(wallId, WALL);
    assert.deepEqual(quantities(wallId), {});
    const reopened = await new IfcParser().parseColumnar(new TextEncoder().encode(exportText()).buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.equal(extractQuantitiesOnDemand(reopened, wallId).some((q) => q.name === WALL), false);
  });
});

describe('confirmed STEP quantities (#15445)', () => {
  function options() {
    let seed = 15445;
    return { schema: 'IFC4' as const, timeStamp: '2026-01-01T00:00:00',
      guidRandom: () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 };
  }

  // On main the revert oracle can only ask exportAsync to write the file.
  // It must still reach the assertions about the confirmed quantities.
  function writeConfirmed(writer: StepExporter) {
    return writer.exportSnapshotAsync?.(options()) ?? writer.exportAsync(options());
  }

  it('keeps a disabled refresh for the write while inspection and atomic drafts follow the switch', async t => {
    resize(wallId, 4);
    const inspection = view().snapshotForInspection();
    const writer = new StepExporter(dataStore(), inspection);
    const expected = writer.export(options());
    let clock = 0;
    t.mock.method(performance, 'now', () => clock += 20);
    const writing = writeConfirmed(writer);
    const prepared = view().prepareAtomic(draft => {
      applyEditedQuantityRefresh(true);
      return Array.from(draft.getQuantityBaseRevisions());
    });
    assert.ok(prepared.result.some(row => row.entityId === wallId));
    assert.deepEqual(Array.from(inspection.getQuantityBaseRevisions()), prepared.result);
    const saved = await writing;
    assert.equal(Buffer.compare(saved.content, expected.content), 0);
    assert.deepEqual(saved.stats, expected.stats);
  });

  for (const phase of ['at the first pause', 'between quantity reads'] as const) {
    it(`keeps the confirmed refresh setting when switched off ${phase}`, async t => {
      const ids = [wallId];
      if (phase === 'between quantity reads') {
        // Cross the writer's batch boundary with distinct loaded quantity sets.
        for (let y = 8; y < 46; y += 2) {
          const wall = s().addWall(MODEL_ID, STOREY, { Start: [0, y, 0], End: [8, y, 0], Thickness: 0.2, Height: 3 });
          assert.ok('expressId' in wall);
          ids.push(wall.expressId);
        }
        const step = exportText();
        s().exitModelWorkspace();
        configureMutationView(await seedModelingSession({ step }), dataStore());
        assert.ok(s().enterModelWorkspace());
      }
      applyEditedQuantityRefresh(true);
      for (const id of ids) resize(id, 4);
      const writer = new StepExporter(dataStore(), view());
      const expected = writer.export(options());
      let clock = 0;
      t.mock.method(performance, 'now', () => clock += 20);
      const readers = MutablePropertyView.prototype;
      const nominate = t.mock.method(readers, 'getQuantityBaseRevisions');
      const read = readers.getQuantitiesForEntity;
      const before = new Set<number>(), after = new Set<number>();
      t.mock.method(readers, 'getQuantitiesForEntity', function (this: MutablePropertyView, ...args: Parameters<typeof read>) {
        if (this !== view() && nominate.mock.callCount() && ids.includes(args[0])) {
          if (phase === 'between quantity reads' && !before.size) queueMicrotask(() => applyEditedQuantityRefresh(false));
          (isEditedQuantityRefreshEnabled() ? before : after).add(args[0]);
        }
        return read.apply(this, args);
      });
      const writing = writeConfirmed(writer);
      if (phase === 'at the first pause') {
        assert.equal(nominate.mock.callCount(), 0);
        applyEditedQuantityRefresh(false);
      }
      const saved = await writing;
      if (phase === 'between quantity reads') assert.ok(before.size && after.size, 'the toggle split the quantity reads');
      assert.equal(quantities(wallId).Height, 3, 'the live view follows the switch');
      assert.equal((await fileQuantities(new TextDecoder().decode(saved.content), ids[ids.length - 1])).Height, 4);
      assert.equal(Buffer.compare(saved.content, expected.content), 0);
      assert.deepEqual(saved.stats, expected.stats);
    });
  }
});

describe('the Quantities tab', () => {
  const select = (expressId: number) => act(() => {
    s().setSelectedEntity({ modelId: MODEL_ID, expressId });
    s().setSelectedEntityId(toGlobalIdFromModels(s().models, MODEL_ID, expressId));
    s().setPropertiesActiveTab('quantities');
  });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  it('offers the switch on a loaded wall, and marks the set it refreshed', async () => {
    resize(wallId, 4);
    select(wallId);
    await settleEdit();
    const panel = render(<PropertiesPanel />);
    await settle();
    const toggle = panel.querySelector('#quantities-update-edited');
    assert.ok(toggle, 'the switch is on the tab');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    assert.doesNotMatch(panel.textContent ?? '', /Updated from geometry/, 'off: the set reads as the file wrote it');
    act(() => { (toggle as HTMLElement).click(); });
    await settle();
    await settleEdit();
    assert.equal(isEditedQuantityRefreshEnabled(), true);
    assert.match(panel.textContent ?? '', /Updated from geometry/);
    assert.match(panel.textContent ?? '', /6\.4/, 'and shows the refreshed volume');
  });
});
