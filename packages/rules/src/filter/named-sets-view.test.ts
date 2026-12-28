/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15259: a property rule on a model with a mutation view decodes the sets it
 * names. The view gives for a name test exactly the sets it gives without one,
 * less those the test refuses, after any edit.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { replayPropertyMutation, undoRecordedMutationOperations, MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { guid, parse, randomModel, randomOf, viewOf, type Random } from './__fixtures__/random-set-models.js';
import { evaluateFilterRules } from './filter-evaluate.js';
import { ownPropertySetsFor } from './filter-evaluate-mutations.js';
import type { PropertyRule } from './filter-rules.js';

type Test = (setName: string) => boolean;
type Sets = ReturnType<MutablePropertyView['getForEntity']>;
type Read = (id: number, before: () => Sets) => Sets;
/** Record numbers are hidden fields, so they are listed for the comparison. */
const shown = (sets: Sets) => sets.map((set) => [Object.keys(set), (set as { expressId?: number }).expressId, set,
  set.properties.map((p) => (p as { expressId?: number }).expressId)]);
const rule = (setName: string, more: Partial<PropertyRule> = {}): PropertyRule => ({ kind: 'property', setName, propertyName: 'A', op: 'isSet', value: '', ...more });
const found = (store: IfcDataStore, mutationView: MutablePropertyView, ...rules: PropertyRule[]) =>
  evaluateFilterRules('m', store, rules, 'AND', { limit: Number.MAX_SAFE_INTEGER, mutationView }).map((e) => e.expressId);
const named = (...names: string[]): Test => (name) => names.includes(name);

/** Two walls. Set 21 `S` (A = x) and set 23 `Other` (A = y) belong to both, set 25 is a second `S` (B = z) of wall 10. */
const walls = () => parse([
  `#10=IFCWALL('${guid(10)}',$,'W0',$,$,$,$,$,$);`, `#11=IFCWALL('${guid(11)}',$,'W1',$,$,$,$,$,$);`,
  `#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);`, `#21=IFCPROPERTYSET('${guid(21)}',$,'S',$,(#20));`,
  `#22=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('y'),$);`, `#23=IFCPROPERTYSET('${guid(23)}',$,'Other',$,(#22));`,
  `#24=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('z'),$);`, `#25=IFCPROPERTYSET('${guid(25)}',$,'S',$,(#24));`,
  `#31=IFCRELDEFINESBYPROPERTIES('${guid(31)}',$,$,$,(#10,#11),#21);`, `#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#10,#11),#23);`,
  `#33=IFCRELDEFINESBYPROPERTIES('${guid(33)}',$,$,$,(#10),#25);`,
]);

describe('a view reads the property sets a rule names (#15259)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('passes over the members of the other sets, and does not keep the short answer', async () => {
    const store = await walls();
    const view = viewOf(store);
    const spy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    expect(found(store, view, rule('Other'))).toEqual([10, 11]);
    const read = new Set(spy.mock.calls.map(([ref]) => ref.expressId));
    expect(read.has(22)).toBe(true);
    expect(read.has(20) || read.has(24)).toBe(false);
    expect(view.getForEntity(10).map((set) => set.name)).toEqual(['S', 'Other', 'S']);
    expect(view.getBasePropertiesForEntity(10)).toHaveLength(3);
  });

  it.each<[string, (view: MutablePropertyView) => void, Record<string, number[]>]>([
    ['a set renamed by its record to the asked name, and away from it', (view) => { view.setPositionalAttribute(23, 2, 'New'); }, { New: [10, 11], Other: [], S: [10, 11] }],
    ['a set renamed by an edit of the element', (view) => { view.renameProperty([10], { psetName: 'Other' }, { psetName: 'New' }); }, { New: [10], Other: [11], S: [10, 11] }],
    ['a property moved to another set', (view) => { view.renameProperty([11], { psetName: 'Other', propName: 'A' }, { psetName: 'S', propName: 'A2' }); }, { Other: [10], S: [10, 11] }],
    ['a set an edit makes', (view) => { view.createPropertySet(11, 'New', [{ name: 'A', value: 'n' }]); }, { New: [11], Other: [10, 11] }],
    ['a set an edit makes beside one of the file with its name', (view) => { view.createPropertySet(11, 'Other', [{ name: 'B', value: 'n' }]); }, { Other: [10, 11], S: [10, 11] }],
    ['a property an edit adds to a set, and one it deletes', (view) => { view.setProperty(11, 'New', 'A', 'n', PropertyValueType.String); view.deleteProperty(10, 'Other', 'A'); }, { New: [11], Other: [11], S: [10, 11] }],
    ['two sets of one name, the first of them deleted by its GlobalId', (view) => { view.deletePropertySet(10, 'S', { globalId: guid(21) }); }, { S: [11], Other: [10, 11] }],
    ['sets deleted by name', (view) => { view.deletePropertySet(10, 'S'); }, { S: [11], Other: [10, 11] }],
    ['a set whose GlobalId an edit gives to another, then deleted by it', (view) => { view.setPositionalAttribute(23, 0, guid(21)); view.deletePropertySet(10, 'S', { globalId: guid(21) }); }, { S: [11], Other: [10, 11] }],
    ['a relation an edit makes', (view) => {
      const set = view.createEntity('IFCPROPERTYSET', [guid(90), null, 'New', null, ['#20']]);
      view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(91), null, null, null, ['#11'], `#${set.expressId}`]);
    }, { New: [11], S: [10, 11] }],
    ['a deleted relation', (view) => { view.deleteEntity(32); }, { Other: [], S: [10, 11] }],
  ])('answers as when it reads all sets: %s', async (_label, edit, expected) => {
    const store = await walls();
    const view = viewOf(store);
    view.setExpressIdWatermark(100);
    edit(view);
    for (const [name, ids] of Object.entries(expected)) expect(found(store, view, rule(name)), name).toEqual(ids);
    for (const id of [10, 11]) for (const name of ['S', 'Other', 'New', 'Nowhere']) {
      expect(shown(view.getForEntity(id, undefined, { asked: named(name) }))).toEqual(shown(view.getForEntity(id).filter((set) => set.name === name)));
    }
  });

  it('reads all sets of an element with a set deleted by its GlobalId, to tell that set from the others', async () => {
    const store = await walls();
    const view = viewOf(store);
    const asked: string[] = [];
    view.setOnDemandExtractor((id, _view, _occurrence, options) => { asked.push(`${id} ${options?.asked ? 'by name' : 'all'}`); return []; }, { readsByName: true });
    view.deletePropertySet(10, 'S', { globalId: guid(21) });
    asked.length = 0;
    for (const id of [10, 11]) view.getForEntity(id, undefined, { asked: named('Other') });
    expect(asked.slice(0, 1).concat(asked.slice(-1))).toEqual(['10 all', '11 by name']);
    expect(asked).not.toContain('10 by name');
  });

  it('leaves calls alone that pass more than the element, as `map` does', async () => {
    const store = await walls();
    const view = viewOf(store);
    const received: number[] = [];
    view.setOnDemandExtractor((...args) => { received.push(args.length); return extractPropertiesOnDemand(store, args[0], args[1], args[2]); });
    expect([10, 11].map(view.getBasePropertiesForEntity.bind(view)).map((sets) => sets.length)).toEqual([3, 2]);
    const read = view.getForEntity.bind(view) as (id: number, provider: undefined, more: unknown) => Sets;
    expect([10, 11].map((id, _index, all) => read(id, undefined, all).length)).toEqual([3, 2]);
    expect(new Set(received)).toEqual(new Set([3]));
    const extract = extractPropertiesOnDemand.bind(null, store, 10, view), names = (sets: { name: string }[]) => sets.map((set) => set.name);
    const own = [10, 11].map((id) => names(extractPropertiesOnDemand(store, 10, view, id)));
    expect(own[0]).toEqual(['S', 'Other', 'S']);
    expect([10, 11].map(extract).map(names)).toEqual(own);
    expect(Array.from([10, 11], extract).map(names)).toEqual(own);
    expect(names([10, 11].flatMap(extract))).toEqual(own.flat());
    expect([view, view].map(ownPropertySetsFor.bind(null, store, 10)).map(names)).toEqual([own[0], own[0]]);
  });

  it.each<[string, (store: IfcDataStore, read: Read) => MutablePropertyView]>([
    ['a subclass', (store, read) => new (class extends MutablePropertyView { override getBasePropertiesForEntity(id: number) { return read(id, () => super.getBasePropertiesForEntity(id)); } })(store.properties, 'm')],
    ['a view itself', (store, read) => {
      const view = new MutablePropertyView(store.properties, 'm'), before = view.getBasePropertiesForEntity.bind(view);
      view.getBasePropertiesForEntity = (id) => read(id, () => before(id));
      return view;
    }],
    ['the class', (store, read) => {
      const before = MutablePropertyView.prototype.getBasePropertiesForEntity;
      vi.spyOn(MutablePropertyView.prototype, 'getBasePropertiesForEntity').mockImplementation(function (this: MutablePropertyView, id) { return read(id, () => before.call(this, id)); });
      return new MutablePropertyView(store.properties, 'm');
    }],
  ])('reads through a getBasePropertiesForEntity that %s puts in place', async (_label, make) => {
    const store = await walls();
    const host = { name: 'Host', globalId: guid(500), properties: [{ name: 'A', type: PropertyValueType.String, value: 'yes' }] };
    const view = make(store, (id, before) => id === 11 ? [...before(), host] : before());
    view.setOnDemandExtractor((id, current = view, occurrence = id, options) => extractPropertiesOnDemand(store, id, current, occurrence, options) as Sets, { readsByName: true });
    const names = (id: number, ...asked: string[]) => view.getForEntity(id, undefined, asked.length ? { asked: named(...asked) } : undefined).map((set) => set.name);
    expect([names(10), names(11)]).toEqual([['S', 'Other', 'S'], ['S', 'Other', 'Host']]);
    expect([names(10, 'Host', 'Other'), names(11, 'Host', 'Other')]).toEqual([['Other'], ['Other', 'Host']]);
    expect(view.getPropertyValue(11, 'Host', 'A')).toBe('yes');
    expect(found(store, view, rule('Host', { op: 'eq', value: 'yes' }))).toEqual([11]);
    view.setProperty(11, 'Host', 'A', 'no', PropertyValueType.String);
    expect(found(store, view, rule('Host', { op: 'eq', value: 'no' }))).toEqual([11]);
  });

  /** What a host may have written before: an extractor with a fourth parameter of its own, which the view never fills. */
  it.each<[string, (view: MutablePropertyView, read: (id: number) => Sets) => void]>([
    ['a flag', (view, read) => view.setOnDemandExtractor((id, _view, _occurrence, metadataOnly = false) => metadataOnly ? [] : read(id))],
    ['a set of names', (view, read) => view.setOnDemandExtractor((id: number, _view?: MutablePropertyView, _occurrence?: number, names?: ReadonlySet<string>) => read(id).filter((set) => !names || names.has(set.name)))],
    ['a test of names', (view, read) => view.setOnDemandExtractor((id: number, _view?: MutablePropertyView, _occurrence?: number, allows: Test = () => true) => read(id).filter((set) => allows(set.name)))],
    ['options', (view, read) => view.setOnDemandExtractor((id: number, _view?: MutablePropertyView, _occurrence?: number, { none = false }: { none?: boolean } = {}) => none ? [] : read(id))],
    ['a cache', (view, read) => view.setOnDemandExtractor((id: number, _view?: MutablePropertyView, _occurrence?: number, cache = new Map<number, Sets>()) => cache.get(id) ?? cache.set(id, read(id)).get(id)!)],
  ])('calls an extractor whose fourth parameter is %s with three arguments', async (_label, register) => {
    const store = await walls(), view = viewOf(store);
    register(view, (id) => extractPropertiesOnDemand(store, id, view) as Sets);
    expect(view.getForEntity(10, undefined, { asked: named('Other') }).map((set) => set.name)).toEqual(['Other']);
    expect([found(store, view, rule('Other')), found(store, view, rule('S'))]).toEqual([[10, 11], [10, 11]]);
  });

  it('reads by name only while the extractor registered for it is in place, in copies of the view as well', async () => {
    const view = viewOf(await walls()), received: string[] = [];
    const extractor = (label: string) => (...args: unknown[]) => { received.push(`${label} ${args.length}`); return []; };
    const read = (of: MutablePropertyView) => { received.length = 0; of.getForEntity(10, undefined, { asked: named('Other') }); return received.join(); };
    const everywhere = () => [read(view), read(view.snapshotForInspection()), view.runAtomic(read), view.prepareAtomic(read).result];
    view.setOnDemandExtractor(extractor('named'), { readsByName: true });
    const before = view.snapshotForInspection();
    expect(everywhere()).toEqual(Array(4).fill('named 4'));
    view.setOnDemandExtractor(extractor('plain'));
    expect(everywhere()).toEqual(Array(4).fill('plain 3'));
    expect(read(before)).toBe('named 4');
  });

  it('takes all sets from a reader that does not know the name test, and leaves out the others', async () => {
    const store = await walls();
    const view = viewOf(store);
    const set = (name: string) => ({ name, globalId: name, properties: [{ name: 'A', type: PropertyValueType.String, value: 'host' }] });
    view.setOnDemandExtractor((id) => id === 11 ? [set('S'), set('Other')] : []);
    expect(view.getForEntity(11, undefined, { asked: named('Other') }).map((s) => s.name)).toEqual(['Other']);
    expect(view.getForEntity(11, () => [set('S'), set('Other')], { asked: named('S') }).map((s) => s.name)).toEqual(['S']);
    expect(found(store, view, rule('Other', { op: 'eq', value: 'host' }))).toEqual([11]);
  });
});

describe('a view asked for names gives what it gives without, on random models and edits (#15259)', () => {
  const SEEDS = 120, STEPS = 8;
  const SET_NAMES = ['Pset_WallCommon', 'pset_WALLcommon', 'Pset_DoorCommon', 'Other', '/Wall/', 'Café', '', 'New', 'A:B'];
  /** Per kind, the edits that changed the sets of an element. */
  const kinds = new Map<string, number>();
  const setsOf = (view: MutablePropertyView, elements: readonly number[]) => JSON.stringify(elements.map((id) => shown(view.getForEntity(id))));

  /** `elements` are the ones to compare: those of the file, and the copies an edit makes. With `relateNew`, the edit relates a set it makes. */
  function edit(r: Random, view: MutablePropertyView, model: ReturnType<typeof randomModel>, elements: number[], relateNew: boolean): void {
    const target = r.of(elements), wall = r.of(model.walls);
    const sets = view.getForEntity(target), set = sets.length ? r.of(sets) : undefined;
    const name = set && r.chance(0.8) ? set.name : r.of(SET_NAMES), property = set ? r.of(set.properties).name : 'A';
    const steps: [string, () => unknown][] = [
      ['set', () => view.setProperty(target, name, r.of([property, 'New', 'B:C']), 'x', PropertyValueType.String)],
      ['delete property', () => { if (!view.deleteProperty(target, name, property)) throw new Error('nothing'); }],
      ['delete by name', () => view.deletePropertySet(target, name, r.chance(0.3) ? { besidePredefined: true } : undefined)],
      ['delete by GlobalId', () => view.deletePropertySet(target, name, { globalId: set?.globalId })],
      ['create', () => view.createPropertySet(target, r.of(SET_NAMES), [{ name: r.of(['A', 'B']), value: 'n' }])],
      ['rename set', () => view.renameProperty([target], { psetName: name }, { psetName: r.of(SET_NAMES) })],
      ['move property', () => view.renameProperty([target], { psetName: name, propName: property }, { psetName: r.of(SET_NAMES), propName: r.of(['A', 'Moved']) })],
      ['rename record', () => view.setPositionalAttribute(r.of(model.sets), 2, r.of([...SET_NAMES, null]))],
      ['GlobalId of a record', () => view.setPositionalAttribute(r.of(model.sets), 0, guid(r.of(model.sets)))],
      ['retype record', () => view.setEntityType(r.of(model.sets), r.of(['IfcDoorLiningProperties', 'IfcElementQuantity']), null, 'IfcPropertySet')],
      ['delete record', () => { if (!view.deleteEntity(r.of([...model.rels, ...model.sets]))) throw new Error('nothing'); }],
      ['alias', () => view.setEntityAlias(wall, r.chance(0.3) ? null : r.of(model.walls))],
      ['copy', () => {
        const copy = view.createEntity('IFCDOOR', [guid(9500 + elements.length), null, 'Copy', null, null, null, null, null, 2, 1, '.DOOR.', '.SINGLE_SWING_LEFT.', null]);
        view.setEntityAlias(copy.expressId, view.resolveBaseEntityId(wall));
        elements.push(copy.expressId);
      }],
      ['new relation', () => {
        view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(9001), null, null, null, [`#${wall}`], `#${r.of(model.sets)}`]);
      }],
      ['undo', () => {
        if (!undoRecordedMutationOperations(view, 1 + r.int(2), (draft, row) => {
          if (row.setOverlay) draft.restoreSetOverlay(row.setOverlay.before);
          else replayPropertyMutation(draft, row, 'undo', true);
        })) throw new Error('nothing');
      }],
    ];
    if (relateNew) {
      const member = view.createEntity('IFCPROPERTYSINGLEVALUE', [r.of(['A', 'B']), null, { typed: { type: 'IfcLabel', value: 'n' } }, null]);
      const made = view.createEntity('IFCPROPERTYSET', [guid(9000), null, r.of(SET_NAMES), null, [`#${member.expressId}`]]);
      view.createEntity('IFCRELDEFINESBYPROPERTIES', [guid(9002), null, null, null, [`#${wall}`], `#${made.expressId}`]);
      // Counts only if the element really has the new set.
      if (view.getForEntity(wall).some((other) => other.globalId === guid(9000) && other.properties.length === 1)) kinds.set('relation to a new set', (kinds.get('relation to a new set') ?? 0) + 1);
      return;
    }
    const [kind, run] = r.chance(0.2) ? steps[steps.length - 1] : r.of(steps);
    const before = setsOf(view, elements), count = elements.length;
    run();
    if (setsOf(view, elements.slice(0, count)) === before && !(elements.length > count && view.getForEntity(elements[count]).length)) return;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }

  it('the same sets, order, members and record numbers', { timeout: 60_000 }, async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let compared = 0, refused = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = randomOf(seed * 6151);
      const model = randomModel(r);
      const view = viewOf(await parse(model.records));
      view.setExpressIdWatermark(10_000);
      const elements = [...model.walls, ...model.types];
      for (let step = 0; step <= STEPS; step++) {
        // One edit of each model relates a new set.
        if (step) try { edit(r, view, model, elements, step === 1 + seed % STEPS); } catch { /* swallow-ok: an edit the view refuses leaves it as it was */ }
        const names = SET_NAMES.filter(() => r.chance(0.25));
        for (const id of elements) {
          // Asked first, so that an answer kept for the element would show in the full read.
          const asked = view.getForEntity(id, undefined, { asked: named(...names) });
          const all = view.getForEntity(id);
          expect(all, `seed ${seed} step ${step} #${id}`).toEqual(view.snapshotForInspection().getForEntity(id));
          expect(shown(asked), `seed ${seed} step ${step} #${id} ${JSON.stringify(names)}`).toEqual(shown(all.filter((set) => names.includes(set.name))));
          if (asked.length) compared++;
          if (asked.length < all.length) refused++;
        }
      }
    }
    expect(compared).toBeGreaterThan(SEEDS);
    expect(refused).toBeGreaterThan(SEEDS);
    expect(kinds.get('relation to a new set')).toBeGreaterThan(SEEDS / 2);
    // Each kind of edit has to change something often enough to count.
    expect([...kinds].filter(([, count]) => count >= 5).map(([kind]) => kind).sort()).toEqual(['GlobalId of a record', 'alias', 'copy', 'create', 'delete by GlobalId',
      'delete by name', 'delete property', 'delete record', 'move property', 'new relation', 'relation to a new set', 'rename record', 'rename set', 'retype record', 'set', 'undo']);
  });
});
