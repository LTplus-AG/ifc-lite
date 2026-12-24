/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089: renaming a set through its own `Name` attribute (named or positional
 * `@2`) keeps pending property and quantity edits with their set across single
 * renames, multi-renames, rename-back, shared owners, merges, undo/redo, and
 * journal replay; refuses only direct user/script renames where an edit could
 * land in another set, never undo/redo/import/remote operations.
 */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import * as mutations from './index.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { prepareMutationViewMerge } from './merge-overlay-state.js';

const WALL_1 = 1;
const WALL_2 = 2;
const PSET = 11;
const PSET_OTHER = 12;
const QSET = 15;
const QSET_OTHER = 16;

function withId<T extends object>(set: T, expressId: number): T {
  return Object.defineProperty(set, 'expressId', { value: expressId });
}

interface FixtureOptions {
  mode?: 'live' | 'file';
  extraPset?: { id?: number; name: string; props: Array<{ name: string; value: string }>; beforePrimary?: boolean; onWall2?: boolean };
  extraQset?: { id?: number; name: string; quants: Array<{ name: string; value: number }>; beforePrimary?: boolean; onWall2?: boolean };
  sharedWithWall2?: boolean;
}

function liveName(view: MutablePropertyView | undefined, id: number, baseName: string): string {
  if (!view) return baseName;
  const pos = view.getPositionalMutationsForEntity(id);
  if (pos?.has(2)) {
    const val = pos.get(2);
    return typeof val === 'string' && val.trim() !== '$' ? val : '';
  }
  const named = view.getAttributeMutationsForEntity(id).find(a => a.name === 'Name');
  if (named !== undefined) return named.value === '$' ? '' : named.value;
  return baseName;
}

function makeView(modelId = 'm', opts: FixtureOptions = {}): MutablePropertyView {
  const mode = opts.mode ?? 'live';
  const view = new MutablePropertyView(null, modelId);

  view.setOnDemandExtractor((entityId, current) => {
    const reader = mode === 'live' ? current : undefined;
    const primary = (): PropertySet => withId({
      name: liveName(reader, PSET, 'P'),
      globalId: 'guid-pset-11',
      properties: [
        { name: 'N', type: PropertyValueType.Label, value: 'a' },
        { name: 'Keep', type: PropertyValueType.Label, value: 'kept' },
      ],
    }, PSET);
    const makeExtra = (): PropertySet | null => {
      const e = opts.extraPset;
      if (!e) return null;
      const onThis = e.onWall2 ? entityId === WALL_2 : entityId === WALL_1;
      if (!onThis) return null;
      const id = e.id ?? PSET_OTHER;
      return withId({
        name: liveName(reader, id, e.name),
        globalId: `guid-pset-${id}`,
        properties: e.props.map(p => ({ name: p.name, type: PropertyValueType.Label, value: p.value })),
      }, id);
    };
    const sets: PropertySet[] = [];
    const extra = makeExtra();
    if (extra && opts.extraPset?.beforePrimary) sets.push(extra);
    if (entityId === WALL_1 || (opts.sharedWithWall2 && entityId === WALL_2)) sets.push(primary());
    if (extra && !opts.extraPset?.beforePrimary) sets.push(extra);
    return sets;
  });

  view.setQuantityExtractor((entityId, current) => {
    const reader = mode === 'live' ? current : undefined;
    const primary = (): QuantitySet => withId({
      name: liveName(reader, QSET, 'Q'),
      globalId: 'guid-qset-15',
      quantities: [
        { name: 'L', type: QuantityType.Length, value: 5 },
        { name: 'Untouched', type: QuantityType.Area, value: 3 },
      ],
    }, QSET);
    const makeExtra = (): QuantitySet | null => {
      const e = opts.extraQset;
      if (!e) return null;
      const onThis = e.onWall2 ? entityId === WALL_2 : entityId === WALL_1;
      if (!onThis) return null;
      const id = e.id ?? QSET_OTHER;
      return withId({
        name: liveName(reader, id, e.name),
        globalId: `guid-qset-${id}`,
        quantities: e.quants.map(q => ({ name: q.name, type: QuantityType.Length, value: q.value })),
      }, id);
    };
    const sets: QuantitySet[] = [];
    const extra = makeExtra();
    if (extra && opts.extraQset?.beforePrimary) sets.push(extra);
    if (entityId === WALL_1 || (opts.sharedWithWall2 && entityId === WALL_2)) sets.push(primary());
    if (extra && !opts.extraQset?.beforePrimary) sets.push(extra);
    return sets;
  });

  return view;
}

const propSummary = (view: MutablePropertyView, id = WALL_1): string[] =>
  view.getForEntity(id).map(s => `${s.name}{${s.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort();

const quantSummary = (view: MutablePropertyView, id = WALL_1): string[] =>
  view.getQuantitiesForEntity(id).map(s => `${s.name}{${s.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort();

describe('#15089 renaming a set keeps pending edits', () => {
  it('moves edited property and quantity values on named and positional rename, undo, and redo', () => {
    const view = makeView();
    view.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);

    const pRename = view.setAttribute(PSET, 'Name', 'R');
    const qRename = view.setAttribute(QSET, 'Name', 'R');
    expect(propSummary(view)).toEqual(['R{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['R{L=7,Untouched=3}']);

    // Undo via replayRecord restores P / Q with edited values
    view.replayRecord(pRename, 'undo', () => view.removeAttributeMutation(PSET, 'Name'));
    view.replayRecord(qRename, 'undo', () => view.removeAttributeMutation(QSET, 'Name'));
    expect(propSummary(view)).toEqual(['P{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['Q{L=7,Untouched=3}']);

    // Redo via replayRecord moves back to R
    view.replayRecord(pRename, 'redo', () => view.setAttribute(PSET, 'Name', 'R', undefined, true));
    view.replayRecord(qRename, 'redo', () => view.setAttribute(QSET, 'Name', 'R', undefined, true));
    expect(propSummary(view)).toEqual(['R{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['R{L=7,Untouched=3}']);

    // Positional @2 overrides named, then undo positional falls back to R
    view.setPositionalAttribute(PSET, 2, 'R2');
    view.setPositionalAttribute(QSET, 2, 'R2');
    expect(propSummary(view)).toEqual(['R2{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['R2{L=7,Untouched=3}']);

    view.removePositionalMutation(PSET, 2);
    view.removePositionalMutation(QSET, 2);
    expect(propSummary(view)).toEqual(['R{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['R{L=7,Untouched=3}']);
  });

  it('handles rename -> edit -> rename again and rename back to old name (condition 5)', () => {
    const view = makeView();
    view.setAttribute(PSET, 'Name', 'R1');
    view.setAttribute(QSET, 'Name', 'R1');
    view.setProperty(WALL_1, 'R1', 'N', 'z', PropertyValueType.Label);
    view.setQuantity(WALL_1, 'R1', 'L', 7, QuantityType.Length);

    view.setAttribute(PSET, 'Name', 'R2');
    view.setAttribute(QSET, 'Name', 'R2');
    expect(propSummary(view)).toEqual(['R2{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['R2{L=7,Untouched=3}']);

    // Rename back to original file name
    view.setAttribute(PSET, 'Name', 'P');
    view.setAttribute(QSET, 'Name', 'Q');
    expect(propSummary(view)).toEqual(['P{Keep=kept,N=z}']);
    expect(quantSummary(view)).toEqual(['Q{L=7,Untouched=3}']);
  });

  it('moves edits of all elements sharing a set and one undo restores all of them (condition 3)', () => {
    const view = makeView('m', { sharedWithWall2: true });
    view.setProperty(WALL_1, 'P', 'N', 'z1', PropertyValueType.Label);
    view.setProperty(WALL_2, 'P', 'N', 'z2', PropertyValueType.Label);
    view.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    view.setQuantity(WALL_2, 'Q', 'L', 9, QuantityType.Length);

    const pRename = view.setAttribute(PSET, 'Name', 'RP');
    const qRename = view.setAttribute(QSET, 'Name', 'RQ');
    expect(propSummary(view, WALL_1)).toEqual(['RP{Keep=kept,N=z1}']);
    expect(propSummary(view, WALL_2)).toEqual(['RP{Keep=kept,N=z2}']);
    expect(quantSummary(view, WALL_1)).toEqual(['RQ{L=7,Untouched=3}']);
    expect(quantSummary(view, WALL_2)).toEqual(['RQ{L=9,Untouched=3}']);

    view.replayRecord(pRename, 'undo', () => view.removeAttributeMutation(PSET, 'Name'));
    view.replayRecord(qRename, 'undo', () => view.removeAttributeMutation(QSET, 'Name'));
    expect(propSummary(view, WALL_1)).toEqual(['P{Keep=kept,N=z1}']);
    expect(propSummary(view, WALL_2)).toEqual(['P{Keep=kept,N=z2}']);
    expect(quantSummary(view, WALL_1)).toEqual(['Q{L=7,Untouched=3}']);
    expect(quantSummary(view, WALL_2)).toEqual(['Q{L=9,Untouched=3}']);
  });

  it('condition 1: refuses only where another set has the new name and same edited member (or steals an added member)', () => {
    // Conflict on wall 2 -> atomic refusal (wall 1 stays on P too)
    const conflict = makeView('m', {
      sharedWithWall2: true,
      extraPset: { name: 'R', props: [{ name: 'N', value: 'other' }], onWall2: true },
    });
    conflict.setProperty(WALL_1, 'P', 'N', 'z1', PropertyValueType.Label);
    conflict.setProperty(WALL_2, 'P', 'N', 'z2', PropertyValueType.Label);
    expect(() => conflict.setAttribute(PSET, 'Name', 'R')).toThrow(/R/);
    expect(propSummary(conflict, WALL_1)).toEqual(['P{Keep=kept,N=z1}']);
    expect(propSummary(conflict, WALL_2)).toEqual(['P{Keep=kept,N=z2}', 'R{N=other}']);
    expect(conflict.getAttributeMutationsForEntity(PSET)).toEqual([]);

    // Deletion of member N also conflicts when another set named R has N
    const delConflict = makeView('m', {
      extraQset: { name: 'R', quants: [{ name: 'L', value: 99 }] },
    });
    delConflict.deleteQuantity(WALL_1, 'Q', 'L');
    expect(() => delConflict.setAttribute(QSET, 'Name', 'R')).toThrow(/R/);
    expect(quantSummary(delConflict)).toEqual(['Q{Untouched=3}', 'R{L=99}']);

    // Brand-new added member stolen by an earlier set named R -> refused
    const addedConflict = makeView('m', {
      extraPset: { name: 'R', props: [{ name: 'Other', value: 'o' }], beforePrimary: true },
    });
    addedConflict.setProperty(WALL_1, 'P', 'BrandNew', 'v', PropertyValueType.Label);
    expect(() => addedConflict.setAttribute(PSET, 'Name', 'R')).toThrow(/R/);
    expect(propSummary(addedConflict)).toEqual(['P{BrandNew=v,Keep=kept,N=a}', 'R{Other=o}']);

    // Same set name WITHOUT the edited member (or only sharing unedited Keep) -> ALLOWED
    const allowed = makeView('m', {
      extraPset: { name: 'R', props: [{ name: 'Keep', value: 'other-kept' }], beforePrimary: true },
      extraQset: { name: 'R', quants: [{ name: 'Untouched', value: 99 }], beforePrimary: true },
    });
    allowed.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    allowed.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
    allowed.setAttribute(PSET, 'Name', 'R');
    allowed.setAttribute(QSET, 'Name', 'R');
    expect(propSummary(allowed)).toEqual(['R{Keep=kept,N=z}', 'R{Keep=other-kept}']);
    expect(quantSummary(allowed)).toEqual(['R{L=7,Untouched=3}', 'R{Untouched=99}']);

    // Clearing Name with pending edits -> refused
    const clear = makeView();
    clear.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    expect(() => clear.setAttribute(PSET, 'Name', '')).toThrow(/Name|empty/i);
    expect(() => clear.setPositionalAttribute(PSET, 2, null)).toThrow(/Name|empty/i);
    expect(propSummary(clear)).toEqual(['P{Keep=kept,N=z}']);
  });

  it('condition 2: never refuses undo, redo, journal import, or remote room operations — warns and leaves conflicting edit under old name', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // 1. Journal import (applyMutations / importMutations)
      const imported = makeView('m', {
        extraPset: { name: 'R', props: [{ name: 'N', value: 'other' }] },
      });
      imported.applyMutations([
        { id: 'm1', type: 'UPDATE_PROPERTY', timestamp: 1, modelId: 'm', entityId: WALL_1, psetName: 'P', propName: 'N', newValue: 'z', valueType: PropertyValueType.Label },
        { id: 'm2', type: 'UPDATE_ATTRIBUTE', timestamp: 2, modelId: 'm', entityId: PSET, attributeName: 'Name', newValue: 'R' },
      ]);
      expect(imported.getAttributeMutationsForEntity(PSET)).toEqual([{ name: 'Name', value: 'R' }]);
      expect(imported.getPropertyMutation(WALL_1, 'P', 'N')?.value).toBe('z');
      expect(imported.getPropertyMutation(WALL_1, 'R', 'N')).toBeUndefined();
      expect(warn).toHaveBeenCalled();

      // 2. Undo / skipHistory never refuses even if target name gained a conflicting set
      warn.mockClear();
      const undone = makeView('m', {
        extraPset: { name: 'P2', props: [{ name: 'N', value: 'other' }] },
      });
      undone.setAttribute(PSET, 'Name', 'R');
      undone.setProperty(WALL_1, 'R', 'N', 'z', PropertyValueType.Label);
      undone.setAttribute(PSET_OTHER, 'Name', 'P'); // Now another set is named P with N!
      // Undoing PSET's rename back to P via removeAttributeMutation must NOT throw:
      undone.removeAttributeMutation(PSET, 'Name');
      expect(undone.getAttributeMutationsForEntity(PSET)).toEqual([]);
      expect(undone.getPropertyMutation(WALL_1, 'R', 'N')?.value).toBe('z');
      expect(warn).toHaveBeenCalled();

      // 3. Remote room marker never refuses
      warn.mockClear();
      const runRemote = (mutations as Record<string, unknown>).runWithoutRenameRefusal as
        | (<T>(view: MutablePropertyView, fn: () => T) => T)
        | undefined;
      expect(typeof runRemote).toBe('function');
      const remote = makeView('m', {
        extraPset: { name: 'R', props: [{ name: 'N', value: 'other' }] },
      });
      remote.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
      runRemote!(remote, () => remote.setAttribute(PSET, 'Name', 'R'));
      expect(remote.getAttributeMutationsForEntity(PSET)).toEqual([{ name: 'Name', value: 'R' }]);
      expect(remote.getPropertyMutation(WALL_1, 'P', 'N')?.value).toBe('z');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('reconciles edits and renames across prepareMutationViewMerge in both directions, with undo/redo and conflict refusal', () => {
    for (const order of ['edit-preferred', 'rename-preferred'] as const) {
      const editView = makeView('edit');
      const renameView = makeView('rename');
      editView.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
      editView.setQuantity(WALL_1, 'Q', 'L', 7, QuantityType.Length);
      renameView.setAttribute(PSET, 'Name', 'R');
      renameView.setAttribute(QSET, 'Name', 'R');

      const [preferred, other] = order === 'edit-preferred' ? [editView, renameView] : [renameView, editView];
      prepareMutationViewMerge(preferred, [other]).commit();

      expect(propSummary(preferred), order).toEqual(['R{Keep=kept,N=z}']);
      expect(quantSummary(preferred), order).toEqual(['R{L=7,Untouched=3}']);

      preferred.removeAttributeMutation(PSET, 'Name');
      preferred.removeAttributeMutation(QSET, 'Name');
      expect(propSummary(preferred), `${order} undo`).toEqual(['P{Keep=kept,N=z}']);
      expect(quantSummary(preferred), `${order} undo`).toEqual(['Q{L=7,Untouched=3}']);

      preferred.setAttribute(PSET, 'Name', 'R', undefined, true);
      preferred.setAttribute(QSET, 'Name', 'R', undefined, true);
      expect(propSummary(preferred), `${order} redo`).toEqual(['R{Keep=kept,N=z}']);
      expect(quantSummary(preferred), `${order} redo`).toEqual(['R{L=7,Untouched=3}']);
    }

    const editView = makeView('edit', { extraPset: { name: 'R', props: [{ name: 'N', value: 'other' }] } });
    const renameView = makeView('rename', { extraPset: { name: 'R', props: [{ name: 'N', value: 'other' }] } });
    editView.setProperty(WALL_1, 'P', 'N', 'z', PropertyValueType.Label);
    renameView.setAttribute(PSET, 'Name', 'R');
    expect(() => prepareMutationViewMerge(editView, [renameView])).toThrow(/R/);
    expect(propSummary(editView)).toEqual(['P{Keep=kept,N=z}', 'R{N=other}']);
  });
});
