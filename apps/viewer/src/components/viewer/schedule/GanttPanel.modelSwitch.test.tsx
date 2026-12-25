/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14946: an edited schedule stays when another open model becomes active, until it is discarded or its model is closed. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { setLocale } from '@/i18n';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { collectChangedModels } from '@/lib/export/model-changes';
import { exportModelStep } from '@/lib/export/model-step-export';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { useViewerStore, type FederatedModel } from '@/store';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { HierarchyPanel } from '../HierarchyPanel.js';
import { GanttPanel } from './GanttPanel.js';

for (const [size, value] of [['offsetHeight', 600], ['clientHeight', 600], ['offsetWidth', 400], ['clientWidth', 400]] as const) {
  Object.defineProperty(HTMLElement.prototype, size, { configurable: true, value });
}

const original = useViewerStore.getState();
const TASK = '0GUID00000000000000021';

beforeEach(() => { setLocale('en'); federationRegistry.clear(); });
afterEach(() => { cleanup(); for (const { id } of getToasts()) dismiss(id); federationRegistry.clear(); useViewerStore.setState(original, true); });

/** A model with one storey, whose name is the text of its row in the tree, and one task. */
async function scheduledModel(id: string, storey: string, elevation: number, task: string): Promise<FederatedModel> {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCBUILDING('0GUID00000000000000002',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0GUID00000000000000003',$,'${storey}',$,$,$,$,$,.ELEMENT.,${elevation}.);
#4=IFCRELAGGREGATES('0GUID00000000000000004',$,$,$,#1,(#2));
#5=IFCRELAGGREGATES('0GUID00000000000000005',$,$,$,#2,(#3));
#20=IFCTASKTIME($,$,$,.WORKTIME.,'P3D','2024-01-01T08:00:00','2024-01-04T08:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$);
#21=IFCTASK('${TASK}',$,'${task}',$,$,'T1',$,$,$,.F.,$,#20,.CONSTRUCTION.);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',$,'Plan',$,$,$,'2024-01-01T00:00:00',$,$,$,$,'2024-01-01T00:00:00',$,.PLANNED.);
#23=IFCRELASSIGNSTOCONTROL('0GUID00000000000000023',$,$,$,(#21),$,#22);
#30=IFCWALL('0GUID00000000000000030',$,'Wall',$,$,$,$,$,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0GUID00000000000000031',$,$,$,(#30),#3);
ENDSEC;
END-ISO-10303-21;`;
  const idOffset = federationRegistry.registerModel(id, 31);
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);
  return { ...fixtureModel(id, { idOffset }), maxExpressId: 31, ifcDataStore };
}

/** A file without a schedule. */
function plainModel(id: string): FederatedModel {
  return { ...fixtureModel(id, { idOffset: federationRegistry.registerModel(id, 31) }), maxExpressId: 31 };
}

const state = () => useViewerStore.getState();
const shown = () => state().scheduleData?.tasks.map((task) => task.name);
const changed = () => collectChangedModels(state()).models.map((model) => [model.id, model.changeCount]);
/** Rename the task and let the panel show it. */
const rename = async (name: string) => {
  act(() => state().updateTask(TASK, { name }));
  await settle();
};
const activate = async (id: string) => {
  act(() => useViewerStore.setState({ activeModelId: id, ifcDataStore: state().models.get(id)?.ifcDataStore ?? null }));
  await settle();
};
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name);
const press = async (name: string, within?: ParentNode) => {
  const found = button(name, within);
  assert.ok(found, `there is a button "${name}"`);
  assert.equal(found.disabled, false, `"${name}" can be pressed`);
  click(found);
  await settle();
};
/** Press Discard, read the question, and answer it. */
const discard = async (answer: 'Discard' | 'Cancel') => {
  await press('Discard schedule changes');
  const question = document.querySelector('[role="alertdialog"]');
  assert.ok(question, 'the question is asked');
  assert.match(question.textContent ?? '', /All edits to the schedule shown here and all generated tasks will be lost\. This cannot be undone\./);
  await press(answer, question);
};
/** The STEP file a download of this model would hold now. */
async function exported(id: string): Promise<string> {
  const { models, scheduleData, scheduleIsEdited, scheduleSourceModelId } = state();
  const dataStore = models.get(id)?.ifcDataStore;
  assert.ok(dataStore);
  const { content } = await exportModelStep({
    modelId: id, dataStore, options: { schema: 'IFC4', includeGeometry: true, applyMutations: true },
    scheduleState: { scheduleData, scheduleIsEdited, scheduleSourceModelId },
  });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

/** Both models open with the tree and the Gantt panel; `house` is active. */
async function openBoth(second?: FederatedModel) {
  const house = await scheduledModel('house', 'House floor', 0, 'Pour');
  const other = second ?? await scheduledModel('bridge', 'Bridge deck', 9, 'Excavate');
  useViewerStore.setState({ ...fixtureModels(house, other), ifcDataStore: house.ifcDataStore, hierarchyMode: 'spatial' });
  await settle();
  const ui = render(<SourceHostProvider><ConfirmDialogHost /><HierarchyPanel /><GanttPanel /></SourceHostProvider>);
  await settle();
  const go = async (storey: string, model: string) => {
    const row = [...ui.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) => item.textContent?.includes(storey));
    assert.ok(row, `the tree has a row for ${storey}`);
    click(row);
    await settle();
    assert.equal(state().activeModelId, model, 'the click made its model active');
  };
  const note = () => [...ui.querySelectorAll('output')].map((item) => item.textContent).join(' ');
  return { toHouse: () => go('House floor', 'house'), toBridge: () => go('Bridge deck', 'bridge'), note };
}

describe('an edited schedule when another open model becomes active (#14946)', () => {
  it('stays on screen with a reason, and can be undone after switching back', async () => {
    const { toHouse, toBridge, note } = await openBoth();
    await rename('Pour, edited');
    assert.doesNotMatch(note(), /appears once/, 'its own model is active');

    await toBridge();
    assert.deepEqual(shown(), ['Pour, edited']);
    assert.match(note(), /This is the edited schedule of “house”\. The schedule of “bridge” appears once these changes are discarded\./);
    assert.deepEqual(changed(), [['house', 1]], 'and still counts as unexported');

    await toHouse();
    await press('Undo schedule edit');
    assert.deepEqual(shown(), ['Pour']);
    await toBridge();
    assert.deepEqual(shown(), ['Excavate'], 'nothing is left to keep');
  });

  it('goes into the export of its own model, also while the other one is active', async () => {
    const { toBridge } = await openBoth();
    await rename('Pour, edited');
    await toBridge();
    assert.match(await exported('house'), /'Pour, edited'/);
    assert.doesNotMatch(await exported('bridge'), /Pour/);
  });

  it('stays when the active model has no data to read a schedule from', async () => {
    await openBoth({ ...plainModel('scan'), ifcDataStore: null });
    await rename('Pour, edited');
    await activate('scan');
    assert.deepEqual(shown(), ['Pour, edited']);
  });

  for (const active of ['house', 'bridge'] as const) {
    it(`is gone after Discard, and in no later export, with ${active} active`, async () => {
      const { toBridge, note } = await openBoth();
      assert.equal(button('Discard schedule changes'), undefined, 'nothing to discard yet');
      await rename('Pour, edited');
      if (active === 'bridge') await toBridge();

      await discard('Discard');
      assert.deepEqual(shown(), [active === 'bridge' ? 'Excavate' : 'Pour']);
      assert.doesNotMatch(note(), /appears once/);
      assert.equal(button('Discard schedule changes'), undefined);
      assert.deepEqual(changed(), []);
      assert.equal(state().dirtyModels.has('house'), false);
      const file = await exported('house');
      assert.match(file, /'Pour'/);
      assert.doesNotMatch(file, /edited/);
    });
  }

  it('is gone as a whole after Discard when it also holds an added task', async () => {
    await openBoth();
    await rename('Pour, edited');
    act(() => { state().addTask({ nameDefault: 'Curing, edited' }); });
    await settle();
    assert.deepEqual(shown(), ['Pour, edited', 'Curing, edited']);

    await discard('Discard');
    assert.deepEqual(shown(), ['Pour']);
    assert.deepEqual(changed(), []);
    assert.doesNotMatch(await exported('house'), /edited/);
  });

  it('is unchanged when the question is cancelled', async () => {
    const { toHouse, toBridge } = await openBoth();
    await rename('Pour, edited');
    await toBridge();
    await discard('Cancel');
    assert.deepEqual(shown(), ['Pour, edited']);
    assert.deepEqual(changed(), [['house', 1]]);
    await toHouse();
    await press('Undo schedule edit');
    assert.deepEqual(shown(), ['Pour']);
  });

  it('goes with its model: closing it shows the schedule of the other one', async () => {
    const { toBridge, note } = await openBoth();
    await rename('Pour, edited');
    await toBridge();
    act(() => state().removeModel('house'));
    await settle();
    assert.deepEqual(shown(), ['Excavate']);
    assert.doesNotMatch(note(), /appears once/);
  });

  it('goes with its model, also when the other one has no schedule', async () => {
    await openBoth(plainModel('plain'));
    await rename('Pour, edited');
    await activate('plain');
    assert.deepEqual(shown(), ['Pour, edited']);
    act(() => state().removeModel('house'));
    await settle();
    assert.equal(state().scheduleData, null);
  });

  it('is not replaced unasked by a schedule generated for the other model', async () => {
    const { toBridge } = await openBoth();
    await rename('Pour, edited');
    await toBridge();
    const generate = async (answer: 'Discard' | 'Cancel') => {
      await press('Generate schedule', document.querySelector('[role="dialog"]') ?? undefined);
      const question = document.querySelector('[role="alertdialog"]');
      assert.ok(question, 'the question is asked');
      await press(answer, question);
    };
    await press('Generate construction schedule');
    await generate('Cancel');
    assert.deepEqual(shown(), ['Pour, edited']);
    await generate('Discard');
    await waitFor(() => state().scheduleSourceModelId === 'bridge', 'the generated schedule belongs to the active model');
    assert.doesNotMatch((shown() ?? []).join(), /edited/);
  });
});

const CHANGED = 'The schedule or the active model has changed in the meantime. Nothing was discarded or replaced.';
const messages = () => getToasts().map(({ message }) => message);
/** Pick a file with one task for the import. It is read asynchronously, so it is not read yet when this returns. */
const pickSchedule = () => {
  const input = document.querySelector<HTMLInputElement>('input[accept=".xml,.csv,.txt"]');
  assert.ok(input);
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['Name,Start\nPainting,2026-01-05\n'], 'plan.csv')] });
  act(() => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
};

describe('an answer about a schedule that has changed since (#14946)', () => {
  const question = () => {
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog, 'the question is asked');
    return dialog;
  };
  /** The edited schedule of the house while the bridge is active, and Generate pressed for the bridge. */
  const askToGenerate = async () => {
    const { toBridge } = await openBoth();
    await rename('Pour, edited');
    await toBridge();
    await press('Generate construction schedule');
    await press('Generate schedule', document.querySelector('[role="dialog"]') ?? undefined);
  };
  const staysEdited = () => {
    assert.deepEqual(shown(), ['Pour, edited again']);
    assert.equal(state().scheduleSourceModelId, 'house');
    assert.deepEqual(messages(), [CHANGED]);
  };

  it('discards nothing', async () => {
    await openBoth();
    await rename('Pour, edited');
    await press('Discard schedule changes');
    await rename('Pour, edited again');
    await press('Discard', question());
    staysEdited();
  });

  it('generates nothing', async () => {
    await askToGenerate();
    await rename('Pour, edited again');
    await press('Discard', question());
    staysEdited();
  });

  it('generates nothing when it changes between the answer and the commit', async (t: TestContext) => {
    await askToGenerate();
    const dialog = question();
    const frame = globalThis.requestAnimationFrame;
    let edited = false;
    t.mock.method(globalThis, 'requestAnimationFrame', (run: FrameRequestCallback) => frame((time) => {
      if (!edited) { edited = true; state().updateTask(TASK, { name: 'Pour, edited again' }); }
      run(time);
    }));
    await press('Discard', dialog);
    staysEdited();
  });

  it('imports nothing after another model became active', async () => {
    const { toBridge } = await openBoth();
    pickSchedule();
    await waitFor(() => button('Replace') !== undefined, 'the file was read');
    await toBridge();
    await press('Replace');
    assert.deepEqual(shown(), ['Excavate']);
    assert.deepEqual(messages(), [CHANGED]);
    assert.equal(button('Replace'), undefined, 'the question is gone');
  });
});

describe('importing a schedule (#15020)', () => {
  const answered = () => waitFor(() => button('Replace') !== undefined || messages().length > 0, 'the file was read');
  const nothingImported = () => {
    assert.deepEqual(messages(), [CHANGED]);
    assert.equal(button('Replace'), undefined, 'no question about the other model');
    assert.doesNotMatch((shown() ?? []).join(), /Painting/);
  };

  it('imports nothing when a model with a schedule becomes active while the file is read', async () => {
    await openBoth();
    pickSchedule();
    await activate('bridge');
    await answered();
    nothingImported();
    assert.deepEqual(shown(), ['Excavate']);
  });

  it('imports nothing when a model without a schedule becomes active while the file is read', async () => {
    await openBoth(plainModel('plain'));
    pickSchedule();
    await activate('plain');
    await answered();
    nothingImported();
    assert.doesNotMatch(await exported('house'), /Painting/);
  });

  it('imports nothing when the model it was picked for is closed while the file is read', async () => {
    await openBoth(plainModel('plain'));
    pickSchedule();
    act(() => state().removeModel('house'));
    await answered();
    nothingImported();
  });

  it('goes to the model it was picked for when that one is active again', async () => {
    await openBoth(plainModel('plain'));
    await activate('plain');
    pickSchedule();
    act(() => useViewerStore.setState({ activeModelId: 'house' }));
    act(() => useViewerStore.setState({ activeModelId: 'plain' }));
    await answered();
    assert.deepEqual(shown(), ['Painting']);
    assert.equal(state().scheduleSourceModelId, 'plain');
  });

  it('asks before it replaces an edited schedule whose tasks were all deleted', async () => {
    await openBoth();
    act(() => state().deleteTask(TASK));
    await settle();
    assert.deepEqual(shown(), []);
    pickSchedule();
    await answered();
    assert.deepEqual(shown(), [], 'nothing is replaced before the answer');
    await press('Replace');
    assert.deepEqual(shown(), ['Painting']);
  });
});
