/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { endRefreshSession, offerRefreshRetry } from '@/lib/refresh-retry';
import { useViewerStore, type FederatedModel } from '@/store';
import { collectChangedModels, totalChangeCount } from './model-changes.js';
import { changesAwaitingRetry, editedSince, unexportedEdits, unsavedChanges } from './unexported-edits.js';

const initial = useViewerStore.getState();
const model = (id: string, schemaVersion: string) => ({ id, name: id, loadedAt: 1, visible: true, collapsed: false, schemaVersion, ifcDataStore: { schemaVersion } }) as unknown as FederatedModel;
const open = (...models: FederatedModel[]) => useViewerStore.setState({ models: new Map(models.map((m) => [m.id, m])) });
const task = (expressId: number) => ({ expressId, globalId: 'task', name: 'Pour', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] });
const schedule = (expressId: number, source: string | null, edited: boolean) => useViewerStore.setState({
  scheduleData: { hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [task(expressId)] }, scheduleSourceModelId: source, scheduleIsEdited: edited,
});
const exportable = () => totalChangeCount(collectChangedModels(useViewerStore.getState()));

afterEach(() => { useViewerStore.setState(initial, true); });

describe('What a replaced model takes with it (#14927)', () => {
  it('counts what the export would write once', () => {
    open(model('a', 'IFC4'));
    const view = new MutablePropertyView(null, 'a');
    view.setProperty(1, 'Pset_Test', 'Rating', 'A', PropertyValueType.String);
    useViewerStore.setState({ mutationViews: new Map([['a', view]]) });
    schedule(0, 'a', false);
    assert.equal(exportable(), 2);
    assert.equal(unexportedEdits().count, 2);
  });

  for (const [what, expressId, edited] of [['an edited', 42, true], ['a generated', 0, false]] as const) {
    it(`counts ${what} schedule of an IFCX model, which no export writes`, () => {
      open(model('a', 'IFC5'));
      schedule(expressId, 'a', edited);
      assert.equal(exportable(), 0);
      assert.deepEqual([...unsavedChanges()], [['a', 1]]);
      assert.equal(unexportedEdits().count, 1);
    });

    it(`counts ${what} schedule that belongs to no open model`, () => {
      open(model('a', 'IFC5'));
      for (const source of [null, 'closed']) {
        schedule(expressId, source, edited);
        assert.equal(exportable(), 0);
        assert.equal(unexportedEdits().count, 1);
      }
    });
  }

  it('counts an edited schedule of an IFCX model next to its other edits', () => {
    open(model('a', 'IFC5'));
    const view = new MutablePropertyView(null, 'a');
    view.setProperty(1, 'Pset_Test', 'Rating', 'A', PropertyValueType.String);
    useViewerStore.setState({ mutationViews: new Map([['a', view]]) });
    schedule(42, 'a', true);
    assert.equal(exportable(), 1);
    assert.equal(unexportedEdits().count, 2);
  });

  it('does not count a schedule as it was read, or an inspected model', () => {
    open(model('a', 'IFC4'));
    useViewerStore.setState({ mutationViews: new Map([['a', new MutablePropertyView(null, 'a')]]) });
    schedule(42, 'a', false);
    assert.equal(unexportedEdits().count, 0);
  });

  describe('and the edits of a model that waits for Retry', () => {
    const offer = () => offerRefreshRetry('could not load', 'Retry', ['b'], () => {}, () => {});
    afterEach(() => { endRefreshSession(); for (const { id } of getToasts()) dismiss(id); });

    it('counts them while Retry is offered', () => {
      open(model('a', 'IFC4'));
      const view = new MutablePropertyView(null, 'b');
      view.setProperty(1, 'Pset_Test', 'Rating', 'A', PropertyValueType.String);
      useViewerStore.setState({ mutationViews: new Map([['b', view]]), georefMutations: new Map([['b', { mapConversion: { eastings: 5 } }]]) });
      assert.equal(unexportedEdits().count, 0);
      offer();
      assert.equal(changesAwaitingRetry(), 2);
      assert.equal(unexportedEdits().count, 2);
      assert.equal(exportable(), 0, 'they cannot be exported now');
      endRefreshSession();
      assert.equal(unexportedEdits().count, 0);
    });

    it('counts its schedule once', () => {
      open(model('a', 'IFC4'));
      schedule(42, 'b', true);
      offer();
      assert.equal(changesAwaitingRetry(), 1);
      assert.equal(unexportedEdits().count, 1);
    });

    it('does not count them twice when the model has a row again', () => {
      open(model('b', 'IFC4'));
      useViewerStore.setState({ georefMutations: new Map([['b', { mapConversion: { eastings: 5 } }]]) });
      offer();
      assert.equal(unexportedEdits().count, 1);
    });
  });

  it('does not count an edit that was undone', () => {
    open(model('a', 'IFC4'));
    const view = new MutablePropertyView(null, 'a');
    view.setAttribute(1, 'Name', 'Renamed', 'Wall');
    useViewerStore.setState({ mutationViews: new Map([['a', view]]) });
    assert.equal(unexportedEdits().count, 1);
    view.setAttribute(1, 'Name', 'Wall', 'Wall');
    assert.equal(view.hasPendingChanges(), true, 'the view keeps the value that was written back');
    assert.equal(unexportedEdits().count, 0);
  });

  it('notices such a schedule when it is edited after the question', () => {
    open(model('a', 'IFC5'));
    const agreed = unexportedEdits();
    schedule(42, 'a', true);
    assert.equal(editedSince(agreed), true);
  });
});
