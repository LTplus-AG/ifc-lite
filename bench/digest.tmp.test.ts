/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** An exported journal gives the state of the session after undo and redo (#14640). */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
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

/** Views whose file properties know their record. A renamed property then claims its source, also without the removal. */
const numbered = new WeakSet<MutablePropertyView>();
function open(ids = false): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  if (ids) numbered.add(view);
  view.setExpressIdWatermark(10);
  view.setOnDemandExtractor(id => id > 2 ? [] : [{ name: PSET, globalId: `p${id}`, properties: [
    ...['Note', 'Keep'].map(name => ({ name, type: Label, value: 'good' })),
    { name: 'Gap', type: Real, value: 20, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' },
    { name: 'Count', type: Integer, value: 5, dataType: 'IFCINTEGER' },
  ].map((property, index) => ids ? { ...property, expressId: 100 * id + index } : property) }]);
  view.setQuantityExtractor(id => id > 2 ? [] : [{ name: QSET, globalId: `q${id}`, quantities: ['Long', 'Wide'].map(name => ({ name, type: Length, value: 1 })) }]);
  return view;
}

/** Undo and redo as a host writes them: the inverse edit, not recorded, and no word to the journal. */
class Host {
  /** `named`: it names the record that it undoes or redoes. */
  constructor(readonly view = open(), private readonly named = false) {}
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
  /** Take back only what the last edit did to its first element. */
  undoFirstOwner(): void {
    const edit = this.undoStack.at(-1), id = edit?.[0].entityId;
    if (!edit || edit.every(row => row.entityId === id)) return this.undo();
    const own = edit.filter(row => row.entityId === id);
    for (const row of [...own].reverse()) this.apply(row, 'undo');
    this.undoStack.splice(-1, 1, edit.filter(row => row.entityId !== id));
    this.redoStack.push(own);
  }
  redo(): void {
    const edit = this.redoStack.pop();
    if (!edit) return;
    for (const row of edit) this.apply(row, 'redo');
    this.undoStack.push(edit);
  }
  private apply(row: Mutation, direction: 'undo' | 'redo'): void {
    if (this.named) this.view.replayRecord(row, direction, () => this.write(row, direction)); else this.write(row, direction);
  }
  private write(row: Mutation, direction: 'undo' | 'redo'): void {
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

/** The two ways a host replays a session: the exported journal, and the records of the view with their marks. */
const WAYS = {
  exported: (view: MutablePropertyView, fresh: MutablePropertyView) => fresh.importMutations(view.exportMutations()),
  records: (view: MutablePropertyView, fresh: MutablePropertyView) => fresh.applyMutations(view.getMutations()),
};
function replay(view: MutablePropertyView, way: keyof typeof WAYS = 'exported'): MutablePropertyView {
  const fresh = open(numbered.has(view));
  for (const entity of view.getNewEntities()) fresh.restoreNewEntity(structuredClone(entity));
  WAYS[way](view, fresh);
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


// The same numbers and times in every run, so that two versions can be compared to the last character.
let tick = 1;
const next = () => (tick = (tick * 48271) % 2147483647) / 2147483647;
Math.random = next; Date.now = () => 1_700_000_000_000;
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: (list: Uint8Array) => { for (let i = 0; i < list.length; i++) list[i] = Math.floor(next() * 256); return list; },
  randomUUID: () => Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') } });
const plain = (view: MutablePropertyView) => JSON.stringify([view.getMutations(), JSON.parse(view.exportMutations()).mutations]);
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
    const pset = pick([PSET, 'Pset_New']), name = pick(['Note', 'Gap', 'A', 'Remark']), value = pick(['good', 'x', 'y', null]);
    const [amount, valueType, unit, dataType] = pick<readonly [string | number | null, PropertyValueType, (string | null)?, string?]>([
      [value, Label], [value, Label], [value, PropertyValueType.Text, undefined, 'IFCTEXT'], [5, Integer], [5, Real], [5, Real, null], [5, Real, 'METRE', 'IFCLENGTHMEASURE'], [20, Real, 'MILLIMETRE']]);
    const qset = pick([QSET, 'Qto_New']), quantity = pick(['Long', 'Wide', 'A']), size = pick([1, 2, 3]), type = pick([Length, Area]);
    const attribute = pick(['Name', 'Tag']);
    return pick<Edit>([
      v => v.setProperty(id, pset, name, amount, valueType, unit, false, dataType),
      v => v.setProperty(id, pset, name, amount, valueType, unit, false, dataType),
      v => v.deleteProperty(id, pset, name),
      // Replacing an added set keeps rows of the old one, which the undo of a later edit then shows.
      v => { if (!v.getPropertyMutationsForSet(id, pset).length) v.createPropertySet(id, pset, [{ name, value: amount, type: valueType, unit: unit ?? undefined, dataType }, { name: 'B', value: 'b', type: Label }]); },
      v => v.deletePropertySet(id, pset),
      v => v.setQuantity(id, qset, quantity, size, type),
      v => v.deleteQuantity(id, qset, quantity),
      v => { if (!['Long', 'Wide', 'A'].some(name => v.getQuantityMutation(id, qset, name))) v.createQuantitySet(id, qset, [{ name: quantity, value: size, quantityType: type }]); },
      v => v.deleteQuantitySet(id, qset),
      v => { // A rename that cannot be done throws and changes nothing.
        const whole = random() < 0.3, set = pick([PSET, 'Pset_New', 'Pset_B']), member = pick(['Note', 'Gap', 'A', 'Remark']);
        try {
          v.renameProperty(pick([[id], [WALL, OTHER], [OTHER, WALL]]), whole ? { psetName: pset } : { psetName: pset, propName: name }, whole ? { psetName: set } : { psetName: set, propName: member });
        } catch (error) { if (!(error instanceof Error)) throw error; }
      },
      v => v.setAttribute(id, attribute, String(value), v.getAttributeMutationsForEntity(id).find(row => row.name === attribute)?.value),
      v => v.setPositionalAttribute(id, size, String(value)),
      v => v.setEntityType(id, pick(['IfcSlab', 'IfcColumn'])),
      v => { v.deleteEntity(id); },
      v => { v.createEntity('IfcSlab', ['x']); },
    ]);
  }


  it('digest', { timeout: 600000 }, () => {
    const out: string[] = []; let marks = 0;
    for (let seed = 0; seed < 480; seed++) {
      const random = generator(seed), host = new Host(open(seed % 2 === 1), seed % 4 > 1), hash = createHash('sha256');
      for (let step = 0; step < 40; step++) {
        const kind = random();
        if (kind < 0.5) host.edit(randomEdit(random, host.view));
        else if (kind < 0.6) host.undoFirstOwner(); else if (kind < 0.8) host.undo(); else host.redo();
        hash.update(plain(host.view)); marks += host.view.getMutations().filter(row => row.undone).length;
      }
      out.push(hash.digest('hex'));
    }
    writeFileSync(process.env.DIGEST!, out.join('\n')); console.log('DIGEST sessions', out.length, 'undone rows seen', marks);
    expect(out.length).toBe(480);
  });
});
