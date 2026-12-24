/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What undo of a compound edit brings back must also fit the other view of a merge (#14779). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { prepareMutationViewMerge } from './merge-overlay-state.js';
import { MutablePropertyView } from './mutable-property-view.js';

type View = MutablePropertyView;
/** Two views of a file whose elements have the set `P`. */
const pair = () => ['a', 'b'].map(id => {
  const view = new MutablePropertyView(null, id);
  view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'p', properties: [{ name: 'A', value: 1, type: PropertyValueType.Real }] }]);
  return view;
});
const merge = (preferred: View, other: View) => prepareMutationViewMerge(preferred, [other]).commit();
const undo = (view: View, count = 1) => undoRecordedMutationOperations(view, count, (draft, row) => {
  if (row.type !== 'UPDATE_ATTRIBUTE') throw new Error(`Unexpected ${row.type}`);
  if (row.oldValue == null) draft.removeAttributeMutation(row.entityId, row.attributeName!);
  else draft.setAttribute(row.entityId, row.attributeName!, String(row.oldValue), undefined, true);
});
const names = (view: View, ...ids: number[]) => ids.map(id => view.getAttributeMutationsForEntity(id)[0]?.value);
const rows = (view: View) => view.getMutations().map(({ id }) => id);
/** A compound edit that forgets all earlier ones; only its undo still knows them. */
const startOver = (view: View, id: number) => recordCompoundMutation(view, draft => { draft.clear(); draft.setAttribute(id, 'Name', 'new'); });

let now = 1_700_000_000_000, step = 1;
beforeEach(() => { step = 1; vi.spyOn(Date, 'now').mockImplementation(() => now += step); });
afterEach(() => { vi.restoreAllMocks(); });

describe('refuses a merge when undo would bring back', () => {
  const edits: Record<string, (view: View) => void> = {
    'a name': view => { view.setAttribute(5, 'Name', 'x'); },
    'a property': view => { view.setProperty(5, 'P', 'A', 3); },
    'the deletion of the element': view => { view.deleteEntity(5); },
    'the deletion of the set': view => { view.deletePropertySet(5, 'P'); },
  };
  describe.each([
    ['the deletion of the element', 'a name'],
    ['the deletion of the element', 'a property'],
    ['the deletion of the set', 'a property'],
    ['a name', 'the deletion of the element'],
    ['a property', 'the deletion of the set'],
  ])('%s, beside %s of the other view', (restored, present) => {
    it.each([['second', false], ['preferred', false], ['second', true]] as const)('from the %s view, the other one started over too: %s', (owner, both) => {
      const [a, b] = pair(), [own, other] = owner === 'second' ? [b, a] : [a, b];
      edits[restored](own);
      startOver(own, 8);
      edits[present](other);
      if (both) startOver(other, 9);
      const before = rows(a);
      expect(() => merge(a, b)).toThrow(/compound edit/);
      expect(rows(a)).toEqual(before);
    });
  });

  it('a name that undo in the other view brings back as well', () => {
    const [a, b] = pair();
    for (const [view, id] of [[a, 8], [b, 9]] as const) { edits['a name'](view); startOver(view, id); }
    expect(() => merge(a, b)).toThrow(/compound edit/);
  });

  it('but not edits of different elements', () => {
    const [a, b] = pair();
    b.deleteEntity(5);
    b.deletePropertySet(6, 'P');
    a.setAttribute(6, 'Name', 'a');
    startOver(b, 8);
    merge(a, b);
    undo(a);
    expect([a.isDeleted(5), names(a, 6, 8)]).toEqual([true, ['a', undefined]]);
  });
});

describe('merging the same view again', () => {
  it('accepts a compound edit that the first merge brought, and imports later edits', () => {
    const [a, b] = pair();
    recordCompoundMutation(b, draft => { draft.setAttribute(5, 'Name', 'b'); draft.setAttribute(6, 'Name', 'b'); });
    merge(a, b);
    merge(a, b);
    expect(rows(a)).toEqual(rows(b));
    b.setAttribute(7, 'Name', 'b');
    recordCompoundMutation(b, draft => { draft.setAttribute(8, 'Name', 'b'); draft.setAttribute(9, 'Name', 'b'); });
    merge(a, b);
    expect(names(a, 5, 6, 7, 8, 9)).toEqual(['b', 'b', 'b', 'b', 'b']);
    expect([undo(a), undo(a), undo(a)]).toEqual([2, 1, 2]);
    expect(a.hasPendingChanges()).toBe(false);
  });

  it('puts a later edit behind the compound edit, also one of the same moment', () => {
    step = 0;
    const [a, b] = pair();
    b.setAttribute(5, 'Name', 'first');
    recordCompoundMutation(b, draft => { draft.removeAttributeMutation(5, 'Name'); draft.setAttribute(6, 'Name', 'b'); });
    merge(a, b);
    b.setAttribute(5, 'Name', 'later');
    merge(a, b);
    expect(rows(a)).toEqual(rows(b));
    undo(a);
    expect(names(a, 5, 6)).toEqual([undefined, 'b']);
    undo(a);
    expect(names(a, 5, 6)).toEqual(['first', undefined]);
  });

  it('still refuses another compound edit of the same field', () => {
    const [a, b] = pair();
    const both = (value: string) => recordCompoundMutation(b, draft => { for (const id of [5, 6]) draft.setAttribute(id, 'Name', value); });
    both('one');
    merge(a, b);
    both('two');
    expect(() => merge(a, b)).toThrow(/compound edit/);
  });
});

describe('undo after a merge puts earlier rows back by time', () => {
  it.each(['second', 'preferred'] as const)('before a newer row of the other view, compound in the %s view', owner => {
    const [a, b] = pair(), [own, other] = owner === 'second' ? [b, a] : [a, b];
    own.setAttribute(5, 'Name', 'old');
    other.setAttribute(1, 'Name', 'between');
    own.setAttribute(6, 'Name', 'old');
    const expected = [rows(own)[0], ...rows(other), rows(own)[1]];
    startOver(own, 8);
    merge(a, b);
    undo(a);
    expect(rows(a)).toEqual(expected);
    undo(a);
    expect(names(a, 5, 1, 6)).toEqual(['old', 'between', undefined]);
    undo(a);
    expect(names(a, 5, 1, 6)).toEqual(['old', undefined, undefined]);
  });

  it.each([[1000.25, 1000.75, 'ab'], [1000.75, 1000.25, 'ba'], [1000.5, 1000.5, 'ba']])('less than a millisecond apart: %d and %d', (first, second, order) => {
    const [a, b] = pair();
    step = 0;
    now = first;
    a.setAttribute(1, 'Name', 'a');
    now = second;
    b.setAttribute(5, 'Name', 'b');
    const expected = order === 'ab' ? [...rows(a), ...rows(b)] : [...rows(b), ...rows(a)];
    now = 1002;
    startOver(b, 8);
    merge(a, b);
    undo(a);
    expect(rows(a)).toEqual(expected);
  });

  it('also where both views started over', () => {
    const [a, b] = pair();
    b.setAttribute(5, 'Name', 'b');
    a.setAttribute(1, 'Name', 'a');
    const expected = [...rows(b), ...rows(a)];
    startOver(b, 8);
    startOver(a, 9);
    merge(a, b);
    undo(a, 2);
    expect(rows(a)).toEqual(expected);
  });

  it('and keeps an earlier compound edit in one piece', () => {
    const [a, b] = pair();
    recordCompoundMutation(b, draft => {
      draft.setAttribute(5, 'Name', 'b');
      a.setAttribute(1, 'Name', 'a');
      draft.setAttribute(6, 'Name', 'b');
    });
    startOver(b, 8);
    merge(a, b);
    undo(a);
    expect(undo(a)).toBe(2);
    expect(names(a, 1, 5, 6)).toEqual(['a', undefined, undefined]);
  });

  it('in 300 fixed random sessions, down to the first edit', () => {
    let seed = 7;
    const next = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % below; };
    for (let round = 0; round < 300; round++) {
      const views = pair(), steps: string[] = [`round ${round}`];
      const edit = () => {
        const side = next(2), view = views[side], id = 10 * (side + 1) + next(4), kind = next(5);
        steps.push(`${side} ${kind} ${id}`);
        if (kind < 3) view.setAttribute(id, 'Name', String(next(100)), names(view, id)[0]); // undo needs the old value
        else if (kind === 3) recordCompoundMutation(view, draft => { for (const each of [id, id + 5]) draft.setAttribute(each, 'Name', String(next(100))); });
        else startOver(view, id);
      };
      for (let count = 3 + next(10); count > 0; count--) edit();
      const [a, b] = views;
      merge(a, b);
      while (a.getMutationCount()) {
        const times = a.getMutations().map(row => row.timestamp);
        expect(times, steps.join(', ')).toEqual([...times].sort((x, y) => x - y));
        undo(a);
      }
      expect(a.hasPendingChanges(), steps.join(', ')).toBe(false);
    }
  }, 60_000); // Takes seconds on a busy machine; the default limit is 5 s.
});
