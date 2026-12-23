/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Creation positions stay valid when views are merged, prepared cooperatively or read from a saved state (#14449). */
import { describe, expect, it } from 'vitest';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { prepareMutationViewMerge } from './merge-overlay-state.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';
import { StoreEditor } from './store-editor.js';

const options = { sourceContentHash: 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };
const row = (expressId: number) => ({ expressId, type: 'IfcWall', attributes: ['g' + expressId] });
const ids = (view: MutablePropertyView) => view.getNewEntities().map(entity => entity.expressId);
const undo = (view: MutablePropertyView) => undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
const reopen = (saved: string) => {
  const view = new MutablePropertyView(null, 'm');
  restoreOverlay(view, saved, options);
  return view;
};
function viewWith(model: string, ...records: number[]): MutablePropertyView {
  const view = new MutablePropertyView(null, model);
  for (const id of records) view.restoreNewEntity(row(id));
  return view;
}

describe('merging views', () => {
  it('keeps merged records before those that an undo brings back', () => {
    const view = viewWith('a', 1, 2);
    recordCompoundMutation(view, draft => { draft.clear(); draft.createEntity('IfcSlab', []); });
    expect(ids(view)).toEqual([3]);
    prepareMutationViewMerge(view, [viewWith('b', 10)]).commit();
    expect(ids(view)).toEqual([10, 3]);
    undo(view);
    expect(ids(view)).toEqual([10, 1, 2]);
    expect(ids(reopen(snapshotOverlay(view, options)))).toEqual([10, 1, 2]);
  });

  it('keeps that order for a compound recorded after an earlier merge', () => {
    const view = viewWith('a', 1, 2);
    prepareMutationViewMerge(view, [viewWith('b', 10, 11)]).commit();
    recordCompoundMutation(view, draft => { draft.clear(); draft.createEntity('IfcSlab', []); });
    prepareMutationViewMerge(view, [viewWith('c', 20)]).commit();
    undo(view);
    expect(ids(view)).toEqual([20, 10, 11, 1, 2]);
  });

  it('keeps edited records in place for an undo', () => {
    const view = new MutablePropertyView(null, 'a'), other = new MutablePropertyView(null, 'b');
    for (const id of [500, 600, 3]) view.setAttribute(id, 'Name', '#900');
    recordCompoundMutation(view, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
    other.setAttribute(550, 'Name', '#900', undefined, true);
    prepareMutationViewMerge(view, [other]).commit();
    expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([550, 500, 3, 700]);
    undo(view);
    expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([550, 500, 600, 3]);
  });

  it('can be repeated many times and still be saved and opened', () => {
    const view = viewWith('a', 1);
    const expected = [1];
    for (let i = 2; i <= 200; i++) {
      prepareMutationViewMerge(view, [viewWith('m' + i, i, 1_000_000_000 + i)]).commit();
      expected.unshift(i, 1_000_000_000 + i);
    }
    expect(ids(view)).toEqual(expected);
    expect(ids(reopen(snapshotOverlay(view, options)))).toEqual(expected);
  });

  it('returns a record deleted before the merge to its place', () => {
    const view = viewWith('a', 5, 3, 9), other = viewWith('b', 40, 30, 50);
    view.deleteEntity(3); other.deleteEntity(30);
    prepareMutationViewMerge(view, [other]).commit();
    const reopened = reopen(snapshotOverlay(view, options));
    for (const target of [view, reopened]) {
      target.restoreNewEntity(row(30)); target.restoreNewEntity(row(3));
      expect(ids(target)).toEqual([40, 30, 50, 5, 3, 9]);
    }
  });
});

it('a cooperative rollback keeps the places of edited records', async () => {
  const view = new MutablePropertyView(null, 'm');
  for (const id of [500, 600, 3]) view.setAttribute(id, 'Name', '#900');
  recordCompoundMutation(view, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
  const editor = new StoreEditor({ entityIndex: { byId: new Map() } }, view);
  const create = async () => editor.prepareEntityOperations(
    [{ kind: 'create', expressId: view.peekNextExpressId(), type: 'IfcWall', attributes: [] }], { yieldTask: async () => undefined });
  const rolledBack = await create();
  rolledBack.commit(); rolledBack.rollback();
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 3, 700]);
  undo(view);
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 600, 3]);
});

it('a cooperative commit keeps the places of edited records', async () => {
  const view = new MutablePropertyView(null, 'm');
  for (const id of [500, 600, 3]) view.setAttribute(id, 'Name', '#900');
  recordCompoundMutation(view, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
  const editor = new StoreEditor({ entityIndex: { byId: new Map() } }, view);
  const created = view.peekNextExpressId();
  const prepared = await editor.prepareEntityOperations(
    [{ kind: 'create', expressId: view.peekNextExpressId(), type: 'IfcWall', attributes: [] }], { yieldTask: async () => undefined });
  prepared.commit();
  undoRecordedMutationOperations(view, 1, draft => { draft.deleteEntity(created); });
  undo(view);
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 600, 3]);
});

describe('saved positions', () => {
  const saved = () => JSON.parse(snapshotOverlay(viewWith('m', 1, 2, 3), options)) as OverlaySnapshotV1;
  const withPositions = (positions: unknown) => {
    const dto = saved();
    return JSON.stringify({ ...dto, state: { ...dto.state, creationPositions: positions } });
  };
  it.each([
    ['another order than the saved records', [[1, 2.5]]],
    ['a position another record has', [[1, 2]]],
    ['the same position twice', [[1, 1.5], [2, 1.5]]],
    ['a record that is not in the state', [[99, 1.5]]],
    ['a record listed twice', [[1, 1.5], [1, 1.6]]],
    ['null instead of a list', null],
    ['a position that is not a number', [[1, '0']]],
    ['a position at the next id', [[3, 4]]],
    ['a position too large to be exact', [[1, -(2 ** 60)]]],
  ])('refuses %s', (_name, positions) => {
    expect(() => reopen(withPositions(positions))).toThrow(/creation position|Expected snapshot rows/);
  });
  it('accepts positions that fit the saved order', () => {
    expect(ids(reopen(withPositions([[1, -4], [2, 0]])))).toEqual([1, 2, 3]);
  });

  it('opens again after a merge below the lowest exact number', () => {
    const view = reopen(withPositions([[1, Number.MIN_SAFE_INTEGER]]));
    view.deleteEntity(2);
    prepareMutationViewMerge(view, [viewWith('b', 10, 11, 12)]).commit();
    const reopened = reopen(snapshotOverlay(view, options));
    for (const target of [view, reopened]) {
      expect(ids(target)).toEqual([10, 11, 12, 1, 3]);
      target.restoreNewEntity(row(2));
      expect(ids(target)).toEqual([10, 11, 12, 1, 2, 3]);
    }
  });

  it('opens an older state with very large ids again after saving it', () => {
    const base = 2 ** 52;
    const source = viewWith('m', base + 1, base, base + 5, base + 3, base + 2, base + 4);
    source.deleteEntity(base + 4);
    const { creationPositions: _dropped, ...state } = (JSON.parse(snapshotOverlay(source, options)) as OverlaySnapshotV1).state;
    const older = { ...JSON.parse(snapshotOverlay(source, options)), state };
    const view = reopen(JSON.stringify(older)), reopened = reopen(snapshotOverlay(view, options));
    for (const target of [view, reopened]) {
      expect(ids(target)).toEqual([base + 1, base, base + 5, base + 3, base + 2]);
      target.restoreNewEntity(row(base + 4));
      expect(target.createEntity('IfcSlab', []).expressId).toBe(ids(target).at(-1));
      expect(ids(target).slice(0, 6)).toEqual([base + 1, base, base + 5, base + 3, base + 2, base + 4]);
    }
  });
});
