/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15259: a rule reads the property and quantity sets it names, not all sets
 * of every element. The first half counts decoded members and fails where all
 * sets are read. The second half compares random models and rules with a slow
 * reference that reads every set.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { PropertyValueType, RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import {
  attachDataStoreAccessors, EntityExtractor, extractPropertiesOnDemand, extractQuantitiesOnDemand,
  extractTypePropertiesOnDemand, getInheritanceChainAcrossSchemas, IfcParser, mergeInheritedPropertySets,
  normalizeIfcTypeName, type IfcDataStore,
} from '@ifc-lite/parser';
import { __internal, evaluateFilterRules, evaluateFilterRulesFederated } from './filter-evaluate.js';
import { effectiveFilterFields } from './effective-filter-fields.js';
import { quantitySetsFor, typePropertySetsFor } from './filter-evaluate-mutations.js';
import { Rule, type Combinator, type FilterRule, type PropertyRule, type QuantityRule } from './filter-rules.js';

const ALL = { limit: Number.MAX_SAFE_INTEGER };
const guid = (id: number) => String(id).padStart(22, '0');

async function parse(records: readonly string[]): Promise<IfcDataStore> {
  const text = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
}

function viewOf(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties ?? null, 'm');
  view.setOnDemandExtractor((id, current = view, occurrence = id) => extractPropertiesOnDemand(store, id, current, occurrence) as ReturnType<MutablePropertyView['getForEntity']>);
  view.setQuantityExtractor((id, current = view) => extractQuantitiesOnDemand(store, id, current) as ReturnType<MutablePropertyView['getQuantitiesForEntity']>);
  return view;
}

const property = (setName: string, propertyName = 'A', more: Partial<PropertyRule> = {}): PropertyRule =>
  ({ kind: 'property', setName, propertyName, op: 'isSet', value: '', ...more });
const quantity = (setName: string, quantityName = 'Q', more: Partial<QuantityRule> = {}): QuantityRule =>
  ({ kind: 'quantity', setName, quantityName, op: 'gte', value: 0, ...more });

// ── Decoded members ──────────────────────────────────────────────────────────

const WALLS = 30, SETS = 8, MEMBERS = 5;

/** Walls with one asked property and quantity set each beside eight others of either kind. */
function manySets(): string[] {
  const out: string[] = [];
  let next = 10;
  for (let w = 0; w < WALLS; w++) {
    const wall = next++;
    out.push(`#${wall}=IFCWALL('${guid(wall)}',$,'W${w}',$,$,$,$,$,$);`);
    for (let s = 0; s <= SETS; s++) {
      const p = Array.from({ length: MEMBERS }, () => next++), pset = next++, q = next++, qset = next++, r1 = next++, r2 = next++;
      p.forEach((id, i) => out.push(`#${id}=IFCPROPERTYSINGLEVALUE('${'ABCDE'[i]}',$,IFCLABEL('v'),$);`));
      out.push(`#${pset}=IFCPROPERTYSET('${guid(pset)}',$,'${s === 0 ? 'Pset_WallCommon' : `Other_${s}`}',$,(${p.map((id) => `#${id}`).join(',')}));`,
        `#${q}=IFCQUANTITYLENGTH('Q',$,$,1.,$);`,
        `#${qset}=IFCELEMENTQUANTITY('${guid(qset)}',$,'${s === 0 ? 'Qto_Wall' : `Qto_Other_${s}`}',$,$,(#${q}));`,
        `#${r1}=IFCRELDEFINESBYPROPERTIES('${guid(r1)}',$,$,$,(#${wall}),#${pset});`,
        `#${r2}=IFCRELDEFINESBYPROPERTIES('${guid(r2)}',$,$,$,(#${wall}),#${qset});`);
    }
  }
  return out;
}

/** Properties and quantities that `run` decodes. The record of a set is read for its name, at most `readsOfSet` times. */
function decodedBy(run: () => unknown[], matches: number, readsOfSet = 1): number {
  const spy = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
  expect(run()).toHaveLength(matches);
  const types = spy.mock.calls.map(([ref]) => ref.type.toUpperCase());
  spy.mockRestore();
  const members = types.filter((type) => type === 'IFCPROPERTYSINGLEVALUE' || type === 'IFCQUANTITYLENGTH').length;
  expect(types.length - members).toBeLessThanOrEqual(readsOfSet * (SETS + 1) * WALLS);
  return members;
}

describe('members a filter decodes (#15259)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each<[string, readonly FilterRule[], Combinator, number, number]>([
    ['one property', [property('Pset_WallCommon')], 'AND', WALLS, MEMBERS],
    ['another case', [property('pset_wallcommon')], 'AND', WALLS, MEMBERS],
    ['a pattern', [property('/Pset_.*Common/')], 'AND', WALLS, MEMBERS],
    ['absence, which only the project has', [property('Pset_WallCommon', 'A', { op: 'isNotSet' })], 'AND', 1, MEMBERS],
    ['several names', [property('Pset_X'), property('Other_1'), property('Pset_WallCommon')], 'OR', WALLS, 2 * MEMBERS],
    ['no such set', [property('Pset_X')], 'AND', 0, 0],
    ['one quantity', [quantity('Qto_Wall')], 'AND', WALLS, 1],
    ['no such quantity set', [quantity('Qto_X')], 'AND', 0, 0],
  ])('reads only the sets asked for: %s', async (_label, rules, combinator, matches, perWall) => {
    const store = await parse(manySets());
    expect(decodedBy(() => evaluateFilterRules('m', store, rules, combinator, ALL), matches)).toBeLessThanOrEqual(perWall * WALLS);
  });

  it('does the same for a model that came from the worker or the cache', async () => {
    const store = attachDataStoreAccessors(await parse(manySets()));
    expect(decodedBy(() => evaluateFilterRules('m', store, [property('Pset_WallCommon')], 'AND', ALL), WALLS)).toBeLessThanOrEqual(MEMBERS * WALLS);
  });
});

// ── Random models against a reference that reads every set ───────────────────

const NAMES = ['Pset_WallCommon', 'pset_WALLcommon', 'Pset_DoorCommon', 'Other', '/Wall/', 'Caf\\X2\\00E9\\X0\\'];
const ASKED = [...NAMES.slice(0, 5), 'Café', 'CAFÉ', '', 'Nowhere', '/Pset_.*Common/', '/pset_.*/i', '/^$/', '/(/', 'Lining'];
const PROPS = ['A', 'B', 'LiningDepth', 'C'];

function randomOf(seed: number) {
  let state = seed;
  const next = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n), of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}
type Random = ReturnType<typeof randomOf>;

/** What a model of `randomModel` holds, so that a test can require every shape. */
const seen = new Set<string>();

function randomModel(r: Random): { records: string[]; walls: number[]; types: number[]; sets: number[]; rels: number[] } {
  const records: string[] = [], sets: number[] = [], qsets: number[] = [], rels: number[] = [];
  let next = 10;
  const add = (body: (id: number) => string) => { const id = next++; records.push(`#${id}=${body(id)};`); return id; };
  const note = <T>(shape: string, value: T): T => { seen.add(shape); return value; };
  const nameOf = () => r.chance(0.06) ? note('unset name', '$') : r.chance(0.06) ? note('empty name', "''") : r.chance(0.04) ? note('name of another type', '12') : `'${r.of(NAMES)}'`;
  const member = (): number | string => {
    const name = `'${r.of(PROPS)}'`, value = () => r.of(["IFCLABEL('x')", 'IFCREAL(2.)', 'IFCBOOLEAN(.T.)', '$', "IFCLABEL('')"]);
    switch (r.int(7)) {
      case 0: return note('enumeration', add(() => `IFCPROPERTYENUMERATEDVALUE(${name},$,(IFCLABEL('x'),IFCLABEL('y')),$)`));
      case 1: return note('list', add(() => `IFCPROPERTYLISTVALUE(${name},$,(IFCREAL(1.),IFCREAL(2.)),$)`));
      case 2: { const inner = add(() => `IFCPROPERTYSINGLEVALUE('In',$,${value()},$)`); return note('complex', add(() => `IFCCOMPLEXPROPERTY(${name},$,'U',(#${inner}))`)); }
      case 3: if (r.chance(0.3)) return note('missing member', '#99999'); // falls through
      default: return add(() => `IFCPROPERTYSINGLEVALUE(${name},$,${value()},$)`);
    }
  };
  const members = (make: () => number | string) => Array.from({ length: r.chance(0.12) ? note('empty set', 0) : 1 + r.int(3) }, make).map((m) => typeof m === 'number' ? `#${m}` : m).join(',');
  const pset = () => { const id = add((self) => `IFCPROPERTYSET('${guid(self)}',$,${nameOf()},$,(${members(member)}))`); sets.push(id); return id; };
  const qset = () => {
    const list = r.chance(0.08) ? note('broken quantities', '$') : `(${members(() => r.chance(0.1) ? note('missing quantity', '#99998')
      : add(() => `IFCQUANTITYLENGTH('Q',$,$,${r.of(['1.', '-2.', '$', '1.E+999'])},$)`))})`;
    const id = add((self) => `IFCELEMENTQUANTITY('${guid(self)}',$,${nameOf()},$,$,${list})`); qsets.push(id); return id;
  };
  const lining = () => note('predefined set', add((self) => `IFCDOORLININGPROPERTIES('${guid(self)}',$,'Lining',$,0.05,0.04,$,$,$,$,$,$,$,$,$,$,$)`));
  const relate = (to: readonly number[], set: number | string) => { rels.push(add((id) => `IFCRELDEFINESBYPROPERTIES('${guid(id)}',$,$,$,(${to.map((t) => `#${t}`).join(',')}),${typeof set === 'number' ? `#${set}` : set})`)); };

  for (let i = 0; i < 6; i++) pset();
  for (let i = 0; i < 3; i++) qset();
  const types = Array.from({ length: 2 }, () => add((id) => `IFCDOORTYPE('${guid(id)}',$,'T',$,$,${r.chance(0.2) ? '$' : `(${[r.of(sets), r.of(sets), r.of(qsets), ...(r.chance(0.6) ? [lining()] : [])].map((s) => `#${s}`).join(',')})`},$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$)`));
  if (r.chance(0.5)) relate([types[0]], note('set related to a type', pset()));
  const walls = Array.from({ length: 6 }, (_, i) => add((id) => `IFCDOOR('${guid(id)}',$,'D${i}',$,$,$,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$)`));
  for (const wall of walls) for (let i = r.int(4); i > 0; i--) relate([wall], r.chance(0.5) ? pset() : qset());
  relate(walls.slice(1, 4), note('shared set', r.of(sets)));
  relate(walls.slice(0, 2), note('set listed twice', r.of(sets)));
  if (r.chance(0.3)) relate([r.of(walls)], note('set of definitions', `IFCPROPERTYSETDEFINITIONSET((#${r.of(sets)},#${r.of(qsets)}))`));
  if (r.chance(0.3)) relate([r.of(walls)], note('predefined set on an element', lining()));
  if (r.chance(0.2)) relate([r.of(walls)], '#99997');
  types.forEach((type, i) => { const of = walls.slice(i * 2, i * 2 + 2); add((id) => `IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,(${of.map((w) => `#${w}`).join(',')}),#${type})`); });
  // Relationships need not stand in the order of their numbers.
  if (r.chance(0.5)) for (let i = records.length - 1; i > 0; i--) { const j = r.int(i + 1); [records[i], records[j]] = [records[j], records[i]]; }
  return { records, walls, types, sets, rels };
}

function randomRule(r: Random): FilterRule {
  const setName = r.of(ASKED);
  if (r.chance(0.05)) return property('(a+)+', 'A', { setNameKind: 'regex' });
  const setNameKind = r.of([undefined, undefined, undefined, 'literal', setName === '' || setName === '/(/' ? 'literal' : 'regex'] as const);
  if (r.chance(0.3)) return quantity(setName, 'Q', { setNameKind, op: r.of(['gte', 'lt', 'eq'] as const), value: r.of([0, 1]) });
  return property(setName, r.of([...PROPS, 'a', '/[AB]/']), {
    setNameKind, op: r.of(['isSet', 'isNotSet', 'isNull', 'isNotNull', 'isNonEmpty', 'eq', 'ne', 'contains', 'notContains', 'gt'] as const), value: r.of(['x', '2', 'True', '']),
    ...(r.chance(0.2) && { nameCaseMode: 'exact' as const }), ...(r.chance(0.25) && { legacyListFirst: true as const }),
  });
}

const attempt = (run: () => number[]): number[] | string => { try { return run(); } catch (error) { return `threw ${(error as Error).message}`; } };
const typeClassCache = new Map<string, boolean>();
const isTypeClass = (ifcType: string): boolean => {
  let cached = typeClassCache.get(ifcType);
  if (cached === undefined) {
    cached = getInheritanceChainAcrossSchemas(normalizeIfcTypeName(ifcType)).includes('IfcTypeObject');
    typeClassCache.set(ifcType, cached);
  }
  return cached;
};

/** Every set of every element, read as the rules engine did before it asked by name. */
function reference(store: IfcDataStore, rules: readonly FilterRule[], combinator: Combinator, view?: MutablePropertyView): number[] {
  const out: number[] = [];
  for (const id of Array.from(__internal.selectIterationSource(store, rules, combinator, undefined, 'm', view) as Iterable<number>)) {
    if (!id || view?.isDeleted(id)) continue;
    const isType = isTypeClass(effectiveFilterFields(store, view, id).ifcType);
    const matches = (rule: FilterRule): boolean => {
      // Property and quantity rules without a class rule exclude type objects (#15341).
      if (isType) return false;
      if (rule.kind === 'quantity') return __internal.matchQuantityRule(rule, __internal.flattenQtys(quantitySetsFor(store, id, view)));
      if (rule.kind !== 'property') throw new Error(rule.kind);
      const own = view ? view.getForEntity(id) as ReturnType<typeof extractPropertiesOnDemand> : extractPropertiesOnDemand(store, id);
      const type = extractTypePropertiesOnDemand(store, id);
      const typeId = store.relationships.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0] ?? type?.typeId;
      const ofType = type || typeId !== undefined ? typePropertySetsFor(type?.properties ?? [], type?.typeId ?? typeId, view) : [];
      return __internal.matchPropertyRule(rule, rule.legacyListFirst
        ? __internal.flattenPsets([...own, ...ofType], true) : __internal.flattenPsets(mergeInheritedPropertySets(own, ofType)));
    };
    // The rules in order, stopping where the evaluator stops, so that the same rule raises.
    if (combinator === 'AND' ? rules.every(matches) : rules.some(matches)) out.push(id);
  }
  return out;
}

describe('a filter that reads sets by name answers like one that reads all (#15259)', () => {
  const SEEDS = 120;

  function edit(r: Random, view: MutablePropertyView, model: ReturnType<typeof randomModel>): void {
    const target = r.of([...model.walls, ...model.types]);
    const [set] = view.getForEntity(target);
    switch (r.int(8)) {
      case 0: view.setProperty(target, r.of(['Pset_WallCommon', 'New']), 'A', 'x', PropertyValueType.String); break;
      case 1: if (set && !set.predefined) view.deletePropertySet(target, set.name); break;
      case 2: if (set?.globalId && !set.predefined) view.deletePropertySet(target, set.name, { globalId: set.globalId }); break;
      case 3: view.createPropertySet(r.of(model.walls), 'Pset_DoorCommon', [{ name: 'B', value: 'x' }]); break;
      case 4: view.deleteEntity(r.of([...model.walls, ...model.rels])); break;
      case 5: view.setEntityType(r.of(model.walls), 'IfcWall', null, 'IfcDoor'); break;
      case 6: view.setPositionalAttribute(r.of(model.sets), 2, 'Pset_WallCommon'); break;
      default: view.setQuantity(r.of(model.walls), 'Other', 'Q', 5); break;
    }
  }

  it.each(['no view', 'a view without edits', 'a view with edits'] as const)('with %s', async (mode) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let matched = 0, raised = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = randomOf(seed * 7919);
      const model = randomModel(r);
      const store = await parse(model.records);
      const view = mode === 'no view' ? undefined : viewOf(store);
      if (view && mode === 'a view with edits') for (let i = 1 + r.int(3); i > 0; i--) try { edit(r, view, model); } catch { /* swallow-ok: an edit the view refuses leaves it as it was */ }
      for (let query = 0; query < 12; query++) {
        const rules = Array.from({ length: 1 + r.int(4) }, () => randomRule(r));
        const combinator = r.of(['AND', 'OR'] as const);
        const actual = attempt(() => evaluateFilterRules('m', store, rules, combinator, { ...ALL, mutationView: view }).map((e) => e.expressId));
        const expected = attempt(() => reference(store, rules, combinator, view));
        expect(actual, `seed ${seed} ${combinator} ${JSON.stringify(rules)}`).toEqual(expected);
        if (typeof expected === 'string') raised++; else if (expected.length) matched++;
      }
    }
    vi.restoreAllMocks();
    // The comparison is worth something only if both outcomes occur often.
    expect(matched).toBeGreaterThan(SEEDS * 2);
    expect(raised).toBeGreaterThan(10);
    for (const shape of ['unset name', 'empty name', 'name of another type', 'enumeration', 'list', 'complex', 'missing member', 'empty set', 'broken quantities',
      'missing quantity', 'predefined set', 'set related to a type', 'shared set', 'set listed twice', 'set of definitions', 'predefined set on an element']) expect(seen).toContain(shape);
  });

  it('still finds IFCDOORTYPE rows when a class rule explicitly names IfcDoorType, with and without a view (#15341)', async () => {
    const model = randomModel(randomOf(7919));
    const store = await parse(model.records);
    const untouched = viewOf(store);
    const edited = viewOf(store);
    edited.setProperty(model.walls[0], 'Pset_WallCommon', 'Unrelated', '1', PropertyValueType.String);
    const propRules: FilterRule[] = [Rule.ifcType(['IfcDoorType']), property('Pset_Missing', 'C', { op: 'isNotSet' })];
    const qtyRules: FilterRule[] = [Rule.ifcType(['IfcDoorType']), quantity('Other', 'Q', { op: 'lt', value: 100 })];
    const noViewProp = evaluateFilterRules('m', store, propRules, 'AND', ALL).map((e) => e.expressId).sort((a, b) => a - b);
    const noViewQty = evaluateFilterRules('m', store, qtyRules, 'AND', ALL).map((e) => e.expressId).sort((a, b) => a - b);
    expect(noViewProp).toEqual([...model.types].sort((a, b) => a - b));
    expect(noViewProp).toEqual([42, 43]);
    expect(noViewQty.every((id) => model.types.includes(id))).toBe(true);
    for (const view of [untouched, edited]) {
      expect(evaluateFilterRules('m', store, propRules, 'AND', { ...ALL, mutationView: view }).map((e) => e.expressId).sort((a, b) => a - b)).toEqual(noViewProp);
      expect(evaluateFilterRules('m', store, qtyRules, 'AND', { ...ALL, mutationView: view }).map((e) => e.expressId).sort((a, b) => a - b)).toEqual(noViewQty);
    }
  });
});

// ── Runs that pause, groupings, limits ───────────────────────────────────────

describe('a filter that reads sets by name, during and across runs (#15259)', () => {
  const twoWalls = (value: string) => [
    `#10=IFCWALL('${guid(10)}',$,'W0',$,$,$,$,$,$);`, `#11=IFCWALL('${guid(11)}',$,'W1',$,$,$,$,$,$);`,
    `#20=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('${value}'),$);`, `#21=IFCPROPERTYSET('${guid(21)}',$,'S',$,(#20));`,
    `#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#10,#11),#21);`,
  ];
  const run = (store: IfcDataStore, pause: () => void, mutationView?: MutablePropertyView) => {
    const steps: number[][] = [];
    return evaluateFilterRulesFederated([{ id: 'm', store, mutationView }], [property('S', 'A', { op: 'eq', value: 'x' })], 'AND', {
      chunkSize: 1, candidateExpressIdsByModel: new Map([['m', [10, 11]]]),
      onProgress: (scanned, total) => { steps.push([scanned, total]); if (scanned === 1) pause(); },
    }).then((found) => ({ ids: found.map((e) => e.expressId), steps }));
  };

  it('passes over a set whose name has a malformed escape, in any order of elements', async () => {
    const store = await parse([...twoWalls('x').map((record) => record.replace('(#10,#11)', '(#10)')), `#30=IFCPROPERTYSET('${guid(30)}',$,'\\S\\${String.fromCodePoint(0x10ffff)}',$,(#20));`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(31)}',$,$,$,(#11),#30);`]);
    for (const candidateExpressIds of [[10, 11], [11, 10]]) {
      expect(evaluateFilterRules('m', store, [property('S')], 'AND', { ...ALL, candidateExpressIds }).map((e) => e.expressId)).toEqual([10]);
    }
  });

  it('sees an edit made while it pauses', async () => {
    const store = await parse(twoWalls('x'));
    const view = viewOf(store);
    const { ids, steps } = await run(store, () => { view.setProperty(11, 'S', 'A', 'y', PropertyValueType.String); }, view);
    expect(ids).toEqual([10]);
    expect(steps).toEqual([[0, 2], [1, 2], [2, 2]]);
  });

  it('sees a file put into the store while it pauses', async () => {
    const store = await parse(twoWalls('x')), other = await parse(twoWalls('y'));
    const { ids } = await run(store, () => { Object.assign(store, { source: other.source, entityIndex: other.entityIndex }); });
    expect(ids).toEqual([10]);
  });

  it('stops when it is cancelled', async () => {
    const store = await parse(twoWalls('x'));
    const abort = new AbortController();
    await expect(evaluateFilterRulesFederated([{ id: 'm', store }], [property('S')], 'AND', {
      chunkSize: 1, signal: abort.signal, onProgress: (scanned) => { if (scanned === 1) abort.abort(); },
    })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reads what the members of a grouping name, each in turn', async () => {
    const store = await parse(manySets());
    const customGroupings = [{ id: 'g', name: 'G', members: [
      { name: 'none', enabled: true, filter: [{ combinator: 'AND' as const, rules: [property('Pset_X')] }] },
      { name: 'common', enabled: true, filter: [{ combinator: 'AND' as const, rules: [property('Pset_WallCommon', 'B'), quantity('Qto_Wall')] }] },
    ] }];
    const run = () => evaluateFilterRules('m', store, [property('Other_1'), Rule.customGrouping({ name: 'G' }, 'in', ['common'])], 'AND', { ...ALL, customGroupings });
    // Two property sets and a quantity set of one member per wall. The rule and each of the two members read for themselves.
    expect(decodedBy(run, WALLS, 4)).toBeLessThanOrEqual((2 * MEMBERS + 1) * WALLS);
  });

  it('leaves the quantity sets of a model from the cache alone when no rule asks for them', async () => {
    const store = await parse(twoWalls('x'));
    const map = vi.fn(() => { throw new Error('built'); });
    Object.defineProperty(store, 'onDemandQuantityMap', { get: map });
    expect(evaluateFilterRules('m', store, [property('S')], 'AND', ALL)).toHaveLength(2);
    expect(map).not.toHaveBeenCalled();
  });

  it('reads through a view what the view gives: an element that stands for another, or the sets of a host', async () => {
    const store = await parse(twoWalls('x').map((record) => record.replace('(#10,#11)', '(#10)')));
    const ids = (view: MutablePropertyView, value = 'x') =>
      evaluateFilterRules('m', store, [property('S', 'A', { op: 'eq', value })], 'AND', { ...ALL, mutationView: view }).map((e) => e.expressId);
    const alias = viewOf(store);
    alias.setEntityAlias(11, 10);
    expect(alias.hasPendingChanges()).toBe(false);
    expect(ids(alias)).toEqual([10, 11]);
    alias.setEntityAlias(11, null);
    expect(ids(alias)).toEqual([10]);

    const host = viewOf(store);
    host.setOnDemandExtractor((id) => id === 11 ? [{ name: 'S', globalId: guid(21), properties: [{ name: 'A', type: PropertyValueType.String, value: 'host' }] }] : []);
    expect(ids(host)).toEqual([]);
    expect(ids(host, 'host')).toEqual([11]);
  });

  it.each(['without a view', 'with a view'])('fails for a pattern the matcher refuses only where a row is compared: %s', async (label) => {
    const store = await parse([...twoWalls('x').map((record) => record.replace('(#10,#11)', '(#10)')), `#30=IFCPROPERTYSET('${guid(30)}',$,'Empty',$,());`,
      `#31=IFCRELDEFINESBYPROPERTIES('${guid(31)}',$,$,$,(#11),#30);`]);
    // 195 characters, but 260 in the source of the expression, where each slash is escaped.
    const refused = property('a/b'.repeat(65), 'A', { setNameKind: 'regex' });
    const run = (rules: FilterRule[], id: number) => evaluateFilterRules('m', store, rules, 'AND', { ...ALL, candidateExpressIds: [id], ...(label === 'with a view' && { mutationView: viewOf(store) }) });
    expect(run([property('Nowhere'), refused], 10)).toEqual([]);
    expect(run([refused], 11)).toEqual([]);
    expect(() => run([refused], 10)).toThrow('rejected name pattern');
  });

  it.each<[string, readonly FilterRule[], number]>([
    ['reached for each row', [property('/(/')], 4],
    ['never reached', [property('S'), property('/(/')], 0],
    ['reached for a row of an element without the first set', [property('Nowhere'), quantity('/(/'), property('/[/')], 4],
  ])('warns about a pattern that does not compile as often as with all sets read: %s', async (_label, rules, warnings) => {
    const store = await parse([...twoWalls('x'), `#24=IFCPROPERTYSET('${guid(24)}',$,'Other',$,(#20));`, `#25=IFCRELDEFINESBYPROPERTIES('${guid(25)}',$,$,$,(#10,#11),#24);`]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    evaluateFilterRules('m', store, rules, 'OR', { ...ALL, candidateExpressIds: [10, 11] });
    expect(warn.mock.calls.filter(([text]) => String(text).includes('invalid name pattern'))).toHaveLength(warnings);
    warn.mockRestore();
  });

  it('has no limit of quantity sets without a view, and keeps the one a view has', async () => {
    const records = [`#10=IFCWALL('${guid(10)}',$,'W',$,$,$,$,$,$);`, `#11=IFCQUANTITYLENGTH('Q',$,$,1.,$);`];
    for (let i = 0; i < 257; i++) records.push(`#${100 + i}=IFCELEMENTQUANTITY('${guid(100 + i)}',$,'S${i}',$,$,(#11));`, `#${1000 + i}=IFCRELDEFINESBYPROPERTIES('${guid(1000 + i)}',$,$,$,(#10),#${100 + i});`);
    const store = await parse(records);
    const ids = (mutationView?: MutablePropertyView) => evaluateFilterRules('m', store, [quantity('S256')], 'AND', { ...ALL, mutationView }).map((e) => e.expressId);
    expect(ids()).toEqual([10]);
    expect(() => ids(viewOf(store))).toThrow('Native occurrence quantity sets exceed the read limit');
  });
});
