/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** An exported journal gives the state of the session after undo and redo (#14640). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { IfcAttributeValue, Mutation, NewEntity } from './types.js';

const PSET = 'Pset_A', QSET = 'Qto_A', WALL = 1, OTHER = 2;
const { Label, Integer, Real } = PropertyValueType;
const { Length, Area } = QuantityType;

function open(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(10);
  view.setOnDemandExtractor(id => id > 2 ? [] : [{ name: PSET, globalId: `p${id}`, properties: [
    ...['Note', 'Keep'].map(name => ({ name, type: Label, value: 'good' })),
    { name: 'Gap', type: Real, value: 20, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' },
    { name: 'Count', type: Integer, value: 5, dataType: 'IFCINTEGER' }] }]);
  view.setQuantityExtractor(id => id > 2 ? [] : [{ name: QSET, globalId: `q${id}`, quantities: ['Long', 'Wide'].map(name => ({ name, type: Length, value: 1 })) }]);
  return view;
}

/** Undo and redo as a host writes them: the inverse edit, not recorded, and no word to the journal. */
class Host {
  readonly view = open();
  private readonly undoStack: Mutation[][] = [];
  private readonly redoStack: Mutation[][] = [];
  private readonly removed = new Map<number, NewEntity>();

  edit(change: (view: MutablePropertyView) => void): void {
    const seen = new Set(this.view.getMutations().map(row => row.id));
    for (const entity of this.view.getNewEntities()) this.removed.set(entity.expressId, entity); // payloads, for an undone deletion
    change(this.view);
    const written = this.view.getMutations().filter(row => !seen.has(row.id));
    if (!written.length) return;
    this.undoStack.push(written);
    this.redoStack.length = 0;
  }
  undo(): void {
    const edit = this.undoStack.pop();
    if (!edit) return;
    for (const row of [...edit].reverse()) this.apply(row, 'undo');
    this.redoStack.push(edit);
  }
  redo(): void {
    const edit = this.redoStack.pop();
    if (!edit) return;
    for (const row of edit) this.apply(row, 'redo');
    this.undoStack.push(edit);
  }
  private apply(row: Mutation, direction: 'undo' | 'redo'): void {
    const { view } = this, { entityId: id, psetName = '', propName = '', attributeName = '' } = row;
    const undo = direction === 'undo', value = undo ? row.oldValue : row.newValue;
    if (row.setOverlay) return view.restoreSetOverlay(undo ? row.setOverlay.before : row.setOverlay.after);
    switch (row.type) {
      case 'CREATE_PROPERTY': case 'UPDATE_PROPERTY': case 'DELETE_PROPERTY':
        return replayPropertyMutation(view, row, direction, true);
      case 'CREATE_QUANTITY': case 'UPDATE_QUANTITY':
        if (undo && row.type === 'CREATE_QUANTITY') view.removeQuantityMutation(id, psetName, propName);
        else replayQuantityMutation(view, row, direction, true);
        return;
      case 'UPDATE_ATTRIBUTE':
        if (value === null || value === undefined) view.removeAttributeMutation(id, attributeName);
        else view.setAttribute(id, attributeName, String(value), undefined, true);
        return;
      case 'UPDATE_POSITIONAL_ATTRIBUTE': {
        const index = Number(attributeName.slice(1));
        if (value === null || value === undefined) view.removePositionalMutation(id, index);
        else view.setPositionalAttribute(id, index, value as IfcAttributeValue, true);
        return;
      }
      case 'UPDATE_ENTITY_TYPE':
        if (value === null || value === undefined) view.removeTypeMutation(id);
        else view.setEntityType(id, String(value), undo ? undefined : row.predefinedType, undefined, true);
        return;
      case 'CREATE_ENTITY': case 'DELETE_ENTITY':
        if (undo === (row.type === 'CREATE_ENTITY')) {
          const added = view.getNewEntity(id);
          if (added) this.removed.set(id, added);
          view.deleteEntity(id);
        } else if (this.removed.has(id)) view.restoreNewEntity(this.removed.get(id)!);
        else view.restoreFromTombstone(id);
        return;
      default: throw new Error(`No undo for ${row.type}`);
    }
  }
}

function replay(view: MutablePropertyView): MutablePropertyView {
  const fresh = open();
  for (const entity of view.getNewEntities()) fresh.restoreNewEntity(structuredClone(entity));
  fresh.importMutations(view.exportMutations());
  return fresh;
}
const journal = (view: MutablePropertyView): Mutation[] => JSON.parse(view.exportMutations()).mutations;

/** What a reader sees, without the ids of sets and without overrides that repeat the file. */
function shown(view: MutablePropertyView): unknown {
  const byName = <T extends { name: string }>(rows: T[]) => [...rows].sort((a, b) => a.name < b.name ? -1 : 1);
  const ids = [WALL, OTHER, ...view.getNewEntities().map(entity => entity.expressId)];
  return ids.map(id => ({
    id,
    deleted: view.isDeleted(id),
    type: view.getEntityTypeMutation(id)?.newType ?? view.getNewEntityType(id) ?? 'IfcWall',
    attributes: { Name: 'file', Tag: 'file', ...Object.fromEntries(view.getAttributeMutationsForEntity(id).map(row => [row.name, row.value])) },
    positional: [...view.getPositionalMutationsForEntity(id) ?? []].sort(([a], [b]) => a - b),
    psets: byName(view.getForEntity(id)).map(set => [set.name, byName(set.properties).map(p => [p.name, p.value, p.type, p.unit, p.dataType])]),
    qsets: byName(view.getQuantitiesForEntity(id)).map(set => [set.name, byName(set.quantities).map(q => [q.name, q.value, q.type, q.unit])]),
  }));
}

type Edit = (view: MutablePropertyView) => void;
/** Two edits in a row for every kind of record, each on the state the one before left. */
const KINDS: Record<string, [Edit, Edit]> = {
  'property value': [v => v.setProperty(WALL, PSET, 'Note', 'new', Label), v => v.setProperty(WALL, PSET, 'Note', 'newer', Label)],
  'property unit': [v => v.setProperty(WALL, PSET, 'Note', 'good', Label, 'm'), v => v.setProperty(WALL, PSET, 'Keep', 'good', Label, 'mm')],
  'property type and unit': [v => v.setProperty(WALL, PSET, 'Count', 'many', Label, undefined, false, 'IFCLABEL'), v => v.setProperty(WALL, PSET, 'Gap', 1, Real, 'METRE')],
  'unit after unit': [v => v.setProperty(WALL, PSET, 'Gap', 1, Real, 'METRE'), v => v.setProperty(WALL, PSET, 'Gap', 1, Real, 'FOOT', false, 'IFCREAL')],
  'type of an added property': [v => v.setProperty(WALL, 'Pset_New', 'A', 1, Real, 'METRE', false, 'IFCLENGTHMEASURE'), v => v.setProperty(WALL, 'Pset_New', 'A', 1, Integer)],
  'added property': [v => v.setProperty(WALL, PSET, 'More', 'm', Label), v => v.setProperty(WALL, 'Pset_New', 'A', 'a', Label)],
  'deleted property': [v => v.deleteProperty(WALL, PSET, 'Note'), v => v.setProperty(WALL, PSET, 'Note', 'back', Label)],
  // Its redo writes the deleted value back, but with another type: that is no undo of the deletion.
  'deleted property written again with another type': [v => v.deleteProperty(WALL, PSET, 'Note'), v => v.setProperty(WALL, PSET, 'Note', 'good', PropertyValueType.Text, undefined, false, 'IFCTEXT')],
  'property set': [v => v.createPropertySet(WALL, 'Pset_New', [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }]), v => v.deletePropertySet(WALL, 'Pset_New')],
  'property set of the file': [v => v.deletePropertySet(WALL, PSET), v => v.createPropertySet(WALL, PSET, [{ name: 'Note', value: 'mine' }])],
  'one of several property sets': [v => v.deletePropertySet(WALL, PSET, { globalId: 'p1' }), v => v.setProperty(WALL, 'Pset_New', 'A', 'a', Label)],
  'renamed property': [
    v => v.renameProperty([WALL, OTHER], { psetName: PSET, propName: 'Note' }, { psetName: PSET, propName: 'Remark' }),
    v => v.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_B' })],
  'quantity value': [v => v.setQuantity(WALL, QSET, 'Long', 2, Length), v => v.setQuantity(WALL, QSET, 'Long', 2, Area)],
  'added quantity': [v => v.setQuantity(WALL, QSET, 'More', 5, Length), v => v.setQuantity(WALL, 'Qto_New', 'A', 6, Area)],
  'deleted quantity': [v => v.deleteQuantity(WALL, QSET, 'Long'), v => v.deleteQuantity(WALL, QSET, 'Wide')],
  'quantity set': [v => v.createQuantitySet(WALL, 'Qto_New', [{ name: 'A', value: 3, quantityType: Length }]), v => v.deleteQuantitySet(WALL, 'Qto_New')],
  'quantity set beside one with a longer name': [
    v => { v.setQuantity(WALL, 'Qto_New:X', 'A', 3, Length); },
    v => v.createQuantitySet(WALL, 'Qto_New', [{ name: 'A', value: 4, quantityType: Length }])],
  'quantity set of the file': [v => v.deleteQuantitySet(WALL, QSET), v => v.setQuantity(OTHER, QSET, 'Long', 9, Length)],
  'attribute': [v => v.setAttribute(WALL, 'Name', 'new', 'file'), v => v.setAttribute(WALL, 'Name', 'newer', 'new')],
  'attribute without its old value': [v => v.setAttribute(WALL, 'Name', 'new'), v => v.setAttribute(WALL, 'Tag', 'new')],
  'positional attribute': [v => v.setPositionalAttribute(WALL, 5, '#7'), v => v.setPositionalAttribute(WALL, 5, ['#8', '#9'])],
  'class': [v => v.setEntityType(WALL, 'IfcSlab', 'FLOOR', 'IfcWall'), v => v.setEntityType(WALL, 'IfcColumn', null)],
  'deleted element': [v => { v.deleteEntity(WALL); }, v => { v.deleteEntity(OTHER); }],
  'added element': [
    v => { v.setProperty(v.createEntity('IfcSlab', ['x']).expressId, 'Pset_New', 'A', 'a', Label); },
    v => { v.deleteEntity(v.getNewEntities()[0].expressId); }],
};

describe('exported journal after undo and redo (#14640)', () => {
  it.each(Object.entries(KINDS))('gives the state of the session: %s', (_kind, edits) => {
    const host = new Host(), start = shown(host.view);
    const states = [start];
    for (const edit of edits) { host.edit(edit); states.push(shown(host.view)); }
    const check = (state: number) => {
      expect(shown(host.view), 'session').toEqual(states[state]);
      expect(shown(replay(host.view)), 'replayed').toEqual(states[state]);
    };
    check(2);
    host.undo(); check(1);
    host.undo(); check(0);
    expect(journal(host.view)).toEqual([]);
    host.redo(); check(1);
    host.redo(); check(2);
    host.undo(); host.undo();
    // A new edit ends the redo branch; the undone edits stay undone.
    host.edit(v => v.setProperty(OTHER, 'Pset_Last', 'Z', 'z', Label));
    expect(shown(replay(host.view))).toEqual(shown(host.view));
    expect(journal(host.view).map(row => row.psetName)).toEqual(['Pset_Last']);
  });

  it('leaves out only the second of two edits with the same value, and lists it again after a redo', () => {
    const host = new Host();
    host.edit(v => v.setProperty(WALL, PSET, 'Note', 'new', Label));
    host.edit(v => v.setProperty(WALL, PSET, 'Note', 'new', Label));
    const [first, second] = host.view.getMutations().map(row => row.id);
    host.undo();
    expect(journal(host.view).map(row => row.id)).toEqual([first]);
    host.redo();
    expect(journal(host.view).map(row => row.id)).toEqual([first, second]);
    host.undo(); host.undo();
    expect(journal(host.view)).toEqual([]);
  });

  it('keeps the order of the other edits when one before them is undone', () => {
    const { view } = new Host();
    view.setAttribute(WALL, 'Name', 'new', 'file');
    view.setProperty(WALL, PSET, 'Note', 'new', Label);
    view.setAttribute(WALL, 'Tag', 'new', 'file');
    view.setQuantity(WALL, QSET, 'Long', 2, Length);
    const ids = view.getMutations().map(row => row.id);
    view.setAttribute(WALL, 'Name', 'file', undefined, true);
    expect(journal(view).map(row => row.id)).toEqual(ids.slice(1));
    expect(view.getMutations().map(row => [row.id, row.undone])).toEqual(ids.map((id, i) => [id, i === 0 ? true : undefined]));
    expect(shown(replay(view))).toEqual(shown(view));
    view.setAttribute(WALL, 'Name', 'new', undefined, true);
    expect(journal(view).map(row => row.id)).toEqual(ids);
    expect(view.getMutations().some(row => 'undone' in row)).toBe(false);
  });

  it('keeps an added element and its edits when only its deletion is undone', () => {
    const host = new Host();
    host.edit(v => { v.setProperty(v.createEntity('IfcSlab', ['x']).expressId, 'Pset_New', 'A', 'a', Label); });
    const listed = journal(host.view), state = shown(host.view), [{ expressId }] = host.view.getNewEntities();
    host.edit(v => { v.deleteEntity(expressId); });
    expect(journal(host.view)).toEqual([]);
    host.undo();
    expect(journal(host.view)).toEqual(listed);
    expect(shown(replay(host.view))).toEqual(state);
  });

  it('carries the mark through a transaction, an overlay snapshot and a replay of the history', () => {
    const { view } = new Host();
    view.setAttribute(WALL, 'Name', 'new', 'file');
    view.deleteEntity(OTHER);
    view.runAtomic(draft => { draft.setAttribute(WALL, 'Name', 'file', undefined, true); draft.restoreFromTombstone(OTHER); });
    expect(view.getMutations().map(row => row.undone)).toEqual([true, true]);
    const sourceContentHash = 'a'.repeat(64), restored = open();
    restoreOverlay(restored, snapshotOverlay(view, { sourceContentHash }), { sourceContentHash });
    expect(journal(restored)).toEqual([]);
    const fresh = open();
    fresh.applyMutations(view.getMutations());
    expect(fresh.hasChanges()).toBe(false);
  });

  it.each(['undo', 'redo'] as const)('knows the %s of a quantity set after an edit of the set with a longer name', direction => {
    const { view } = new Host();
    view.setQuantity(WALL, 'Qto_New:X', 'A', 3, Length);
    const { setOverlay } = view.createQuantitySet(WALL, 'Qto_New', [{ name: 'A', value: 4, quantityType: Length }]);
    if (direction === 'redo') view.restoreSetOverlay(setOverlay!.before);
    view.setQuantity(WALL, 'Qto_New:X', 'A', 5, Length);
    view.restoreSetOverlay(direction === 'undo' ? setOverlay!.before : setOverlay!.after);
    expect(journal(view).map(row => row.psetName)).toEqual(direction === 'undo' ? ['Qto_New:X', 'Qto_New:X'] : ['Qto_New:X', 'Qto_New', 'Qto_New:X']);
    expect(shown(replay(view))).toEqual(shown(view));
  });

  it('follows the undo and redo of a deletion that keeps the predefined set of the same name', () => {
    const PANEL = 'Panel';
    const withPredefined = () => {
      const view = open();
      view.setOnDemandExtractor(id => id !== WALL ? [] : [
        { name: PANEL, globalId: 'a', properties: [{ name: 'Note', type: Label, value: 'good' }] },
        { name: PANEL, globalId: 'b', predefined: true, properties: [{ name: 'PanelWidth', type: Real, value: 1 }] }]);
      return view;
    };
    const names = (view: MutablePropertyView) => view.getForEntity(WALL).flatMap(set => set.properties.map(p => p.name));
    const again = (view: MutablePropertyView) => { const fresh = withPredefined(); fresh.importMutations(view.exportMutations()); return fresh; };
    const view = withPredefined();
    const { setOverlay } = view.deletePropertySet(WALL, PANEL, { besidePredefined: true });
    expect(names(view)).toEqual(['PanelWidth']);
    expect(names(again(view))).toEqual(['PanelWidth']);
    view.restoreSetOverlay(setOverlay!.before);
    expect(journal(view)).toEqual([]);
    expect(names(again(view))).toEqual(['Note', 'PanelWidth']);
    view.restoreSetOverlay(setOverlay!.after);
    expect(journal(view)).toMatchObject([{ besidePredefined: true }]);
    expect(names(again(view))).toEqual(['PanelWidth']);
  });

  it('follows the example of the issue', () => {
    const { view } = new Host();
    view.setProperty(WALL, PSET, 'Note', 'new');
    view.setProperty(WALL, PSET, 'Note', 'good', PropertyValueType.String, undefined, true);
    expect(view.getPropertyValue(WALL, PSET, 'Note')).toBe('good');
    expect(replay(view).getPropertyValue(WALL, PSET, 'Note')).toBe('good');
    expect(view.getMutationCount()).toBe(1);
  });

  it('keeps an edit whose value was changed outside the journal', () => {
    const { view } = new Host();
    view.setProperty(WALL, PSET, 'Note', 'recorded', Label);
    view.setProperty(WALL, PSET, 'Note', 'from elsewhere', Label, undefined, true);
    expect(journal(view).map(row => row.newValue)).toEqual(['recorded']);
  });

  it('imports a journal of an earlier version, with everything it lists', () => {
    const row = { timestamp: 1, modelId: 'm', entityId: WALL, psetName: PSET, propName: 'Note', valueType: Label };
    const fresh = open();
    fresh.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [
      { ...row, id: 'a', type: 'UPDATE_PROPERTY', oldValue: 'good', newValue: 'one' },
      { ...row, id: 'b', type: 'UPDATE_PROPERTY', oldValue: 'good', newValue: 'two' },
    ] }));
    expect(fresh.getPropertyValue(WALL, PSET, 'Note')).toBe('two');
    expect(journal(fresh)).toHaveLength(2);
  });

  it('lets a new element take the number of one whose creation was undone', () => {
    const host = new Host();
    host.edit(v => { v.createEntity('IfcSlab', ['x']); });
    host.undo();
    const fresh = replay(host.view), { expressId } = fresh.createEntity('IfcSlab', ['y']);
    expect(fresh.isDeleted(expressId)).toBe(false);
  });
});

describe('random edits, undos and redos (#14640)', () => {
  /** A small seeded generator, so that a failure can be repeated. */
  const generator = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  function randomEdit(random: () => number, view: MutablePropertyView): Edit {
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    const id = pick([WALL, WALL, OTHER, ...view.getNewEntities().map(entity => entity.expressId)]);
    const pset = pick([PSET, 'Pset_New']), name = pick(['Note', 'Gap', 'A']), value = pick(['good', 'x', 'y', null]);
    const [amount, valueType, unit, dataType] = pick<readonly [string | number | null, PropertyValueType, string?, string?]>([
      [value, Label], [value, Label], [value, PropertyValueType.Text, undefined, 'IFCTEXT'], [5, Integer], [5, Real], [5, Real, 'METRE', 'IFCLENGTHMEASURE'], [20, Real, 'MILLIMETRE']]);
    const qset = pick([QSET, 'Qto_New']), quantity = pick(['Long', 'Wide', 'A']), size = pick([1, 2, 3]), type = pick([Length, Area]);
    const attribute = pick(['Name', 'Tag']);
    return pick<Edit>([
      v => v.setProperty(id, pset, name, amount, valueType, unit, false, dataType),
      v => v.setProperty(id, pset, name, amount, valueType, unit, false, dataType),
      v => v.deleteProperty(id, pset, name),
      // Replacing an added set keeps rows of the old one, which the undo of a later edit then shows.
      v => { if (!v.getPropertyMutationsForSet(id, pset).length) v.createPropertySet(id, pset, [{ name, value: amount, type: valueType, unit, dataType }, { name: 'B', value: 'b', type: Label }]); },
      v => v.deletePropertySet(id, pset),
      // A deleted quantity written again cannot be undone: its record names no earlier value.
      v => { if (v.getQuantityMutation(id, qset, quantity)?.operation !== 'DELETE') v.setQuantity(id, qset, quantity, size, type); },
      v => v.deleteQuantity(id, qset, quantity),
      v => { if (!['Long', 'Wide', 'A'].some(name => v.getQuantityMutation(id, qset, name))) v.createQuantitySet(id, qset, [{ name: quantity, value: size, quantityType: type }]); },
      v => v.deleteQuantitySet(id, qset),
      v => v.setAttribute(id, attribute, String(value), v.getAttributeMutationsForEntity(id).find(row => row.name === attribute)?.value),
      v => v.setPositionalAttribute(id, size, String(value)),
      v => v.setEntityType(id, pick(['IfcSlab', 'IfcColumn'])),
      v => { v.deleteEntity(id); },
      v => { v.createEntity('IfcSlab', ['x']); },
    ]);
  }

  it.each(Array.from({ length: Number(process.env.JOURNAL_RUNS ?? 60) }, (_, run) => run + Number(process.env.JOURNAL_SEED ?? 0)))('replays the session, seed %i', seed => {
    const random = generator(seed), host = new Host(), steps: string[] = [];
    for (let step = 0; step < 40; step++) {
      const kind = random();
      if (kind < 0.5) host.edit(randomEdit(random, host.view));
      else if (kind < 0.8) host.undo();
      else host.redo();
      steps.push(kind < 0.5 ? host.view.getMutations().at(-1)?.type ?? 'nothing' : kind < 0.8 ? 'undo' : 'redo');
      expect(shown(replay(host.view)), steps.join(', ')).toEqual(shown(host.view));
    }
  });
});
