/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The same seventeen IfcOpenShell examples the parser pins, carried one step
 * further: what filter rules does each one become, and what does the adapter
 * refuse to guess at (#4091)?
 *
 * The `unsupported` assertions matter as much as the rules. A selector that
 * produced no rule and no complaint is the reported defect — the user typed a
 * valid query and got an empty result with nothing to read.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSelector } from '@ifc-lite/query';
import { StringTable, EntityTableBuilder } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { selectorToFilterRules } from './selector-to-rules.js';
import { selectorProblem } from './selector-problems.js';
import { Rule, type FilterRule } from '@ifc-lite/rules';
import { matchPropertyRule } from '@ifc-lite/rules';
import { stringOpMatches } from '@ifc-lite/rules';
import { evaluateFilterRules } from '@ifc-lite/rules';

/**
 * A minimal entity table with only GlobalId populated — enough for
 * `evaluateFilterRules` to walk a `globalId` rule. Mirrors the fixture
 * `filter-evaluate.test.ts` builds; duplicated here (not imported) so this
 * file stays a pure adapter+evaluator round-trip, not a dependency on that
 * file's test-only exports.
 */
function buildGlobalIdStore(ids: readonly string[]): IfcDataStore {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(ids.length, strings);
  ids.forEach((id, i) => builder.add(i + 1, 'IFCWALL', id, `Wall-${i}`, '', '', false, false));
  const entities = builder.build();
  const byType = new Map<string, number[]>([['IFCWALL', ids.map((_, i) => i + 1)]]);
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: ids.length,
    parseTime: 0,
    source: new Uint8Array(0),
    entityIndex: { byId: { ranges: new Uint32Array(0), index: new Map() }, byType },
    strings,
    entities,
    properties: { count: 0 },
    quantities: { count: 0 },
    relationships: { count: 0 },
  } as unknown as IfcDataStore;
}

const GUID = '325Q7Fhnf67OZC$$r43uzK';
const GUID2 = '925Q7Fhnf67OZC$$r43uzZ';

/**
 * A property / quantity rule as the adapter builds it. Both names carry the
 * AST's string-or-regex discriminator, so every expectation states it rather
 * than leaving the matcher to sniff the text back out (#4091).
 */
const prop = (
  set: string,
  name: string,
  op: Parameters<typeof Rule.property>[2],
  value: string,
  kinds: Parameters<typeof Rule.property>[4] = {},
): FilterRule =>
  Rule.property(set, name, op, value, { setNameKind: 'literal', propertyNameKind: 'literal', ...kinds });

const qty = (
  set: string,
  name: string,
  op: Parameters<typeof Rule.quantity>[2],
  value: number,
  kinds: Parameters<typeof Rule.quantity>[4] = {},
): FilterRule =>
  Rule.quantity(set, name, op, value, { setNameKind: 'literal', quantityNameKind: 'literal', ...kinds });

function adapt(text: string, schemaVersion = 'IFC4') {
  const result = parseSelector(text);
  if (!result.ok) throw new Error(`${text} did not parse: ${result.error.message}`);
  const read = selectorToFilterRules(result.query, { schemaVersion });
  return { ...read, unsupported: read.unsupported.map((problem) => selectorProblem(problem).reason) };
}

/** Rules only, for the cases whose `unsupported` list must be empty. */
function rulesOf(text: string, schemaVersion = 'IFC4'): FilterRule[] {
  const out = adapt(text, schemaVersion);
  assert.deepEqual(out.unsupported, [], `expected nothing unsupported in ${text}`);
  assert.equal(out.combinator, 'AND');
  return out.rules;
}

const WALLS = ['IfcWall', 'IfcWallElementedCase', 'IfcWallStandardCase'];
const SLABS = ['IfcSlab', 'IfcSlabElementedCase', 'IfcSlabStandardCase'];
const DOORS = ['IfcDoor', 'IfcDoorStandardCase'];

describe('selectorToFilterRules — the documented examples', () => {
  it('1. a class expands to its subclasses', () => {
    const rules = rulesOf('IfcWall');
    assert.deepEqual(rules, [Rule.ifcType(WALLS, 'in')]);
    // The point of the expansion, stated so deleting it fails here: a file
    // full of IfcWallStandardCase answers a query for IfcWall.
    assert.ok(rules[0] && 'values' in rules[0] && rules[0].values.includes('IfcWallStandardCase'));
  });

  it('1b. an abstract supertype reaches its whole branch', () => {
    const rules = rulesOf('IfcElement');
    assert.equal(rules.length, 1);
    const values = rules[0] && 'values' in rules[0] ? rules[0].values : [];
    assert.ok(values.length > 100, `IfcElement expanded to only ${values.length} names`);
    assert.ok(values.includes('IfcPump'));
    assert.ok(values.includes('IfcWallStandardCase'));
  });

  it('2. several classes fold into ONE rule, which is the OR the grammar means', () => {
    assert.deepEqual(rulesOf('IfcWall, IfcSlab'), [Rule.ifcType([...WALLS, ...SLABS], 'in')]);
  });

  it('3. classes plus a material', () => {
    assert.deepEqual(rulesOf('IfcWall, IfcSlab, material=concrete'), [
      Rule.ifcType([...WALLS, ...SLABS], 'in'),
      Rule.material('eq', 'concrete'),
    ]);
  });

  it('4. a bare GlobalId becomes a globalId rule', () => {
    assert.deepEqual(rulesOf(GUID), [Rule.globalId([GUID], 'in')]);
  });

  it('5. the wall rule survives, the GlobalId subtraction becomes a notIn rule', () => {
    assert.deepEqual(rulesOf(`IfcWall, ! ${GUID}`), [
      Rule.ifcType(WALLS, 'in'),
      Rule.globalId([GUID], 'notIn'),
    ]);
  });

  it('4b. several bare GlobalId terms union into one rule, mirroring how classes fold', () => {
    const GUID2 = '925Q7Fhnf67OZC$$r43uzZ';
    assert.deepEqual(rulesOf(`${GUID}, ${GUID2}`), [Rule.globalId([GUID, GUID2], 'in')]);
  });

  it('4c. a class ADD and a GlobalId ADD in one group is reported, not silently ANDed', () => {
    // IfcOpenShell's `entity()`/`instance()` both `|=` into one accumulator,
    // so `IfcWall, <GUID>` means "walls UNION that element" — a GUID naming
    // a door still matches. This adapter's rule model is AND-only, so an
    // AND of ifcType-in-walls and globalId-in-GUID would narrow to their
    // intersection instead, silently dropping a non-wall GUID's match.
    const out = adapt(`IfcWall, ${GUID}`);
    assert.deepEqual(out.rules, []);
    assert.equal(out.unsupported.length, 1);
    assert.ok(out.unsupported[0]?.includes('IfcWall'), out.unsupported[0]);
    assert.ok(out.unsupported[0]?.includes(GUID), out.unsupported[0]);
  });

  it('6. a class subtraction becomes a notIn rule over the expanded subtree', () => {
    assert.deepEqual(rulesOf('IfcElement, ! IfcWall'), [
      Rule.ifcType(rulesOf('IfcElement').flatMap((r) => ('values' in r ? r.values : [])), 'in'),
      Rule.ifcType(WALLS, 'notIn'),
    ]);
  });

  it('7. Name equality', () => {
    assert.deepEqual(rulesOf('IfcDoor, Name=D01'), [
      Rule.ifcType(DOORS, 'in'),
      Rule.name('eq', 'D01'),
    ]);
  });

  it('8. Name by regular expression', () => {
    assert.deepEqual(rulesOf('IfcDoor, Name=/D[0-9]{2}/'), [
      Rule.ifcType(DOORS, 'in'),
      Rule.name('matches', 'D[0-9]{2}', 'regex'),
    ]);
  });

  it('9. a property in a named set', () => {
    assert.deepEqual(rulesOf('IfcWall, Pset_WallCommon.FireRating=2HR'), [
      Rule.ifcType(WALLS, 'in'),
      prop('Pset_WallCommon', 'FireRating', 'eq', '2HR'),
    ]);
  });

  it('10. four classes and a regex property-set name, which travels as a /…/ literal', () => {
    assert.deepEqual(rulesOf('IfcWall, IfcColumn, IfcBeam, IfcFooting, /Pset_.*Common/.LoadBearing=TRUE'), [
      Rule.ifcType([
        ...WALLS,
        'IfcColumn', 'IfcColumnStandardCase',
        'IfcBeam', 'IfcBeamStandardCase',
        'IfcFooting',
      ], 'in'),
      prop('Pset_.*Common', 'LoadBearing', 'eq', 'TRUE', { setNameKind: 'regex' }),
    ]);
  });

  it('11. != NULL is the isSet presence check', () => {
    const rules = rulesOf('IfcElement, /Pset_.*Common/.FireRating != NULL');
    assert.deepEqual(rules[1], prop('Pset_.*Common', 'FireRating', 'isSet', '', { setNameKind: 'regex' }));
  });

  it('11b. = NULL is isNotSet', () => {
    assert.deepEqual(
      rulesOf('Pset_WallCommon.FireRating = NULL'),
      [prop('Pset_WallCommon', 'FireRating', 'isNotSet', '')],
    );
  });

  it('12. location becomes a storey rule; type= becomes a relating-type-Name rule (#4094)', () => {
    const out = adapt('IfcWall, type=WT01, location="Level 3"');
    assert.deepEqual(out.rules, [
      Rule.ifcType(WALLS, 'in'),
      Rule.typeName('eq', 'WT01'),
      Rule.storey(['Level 3'], 'in'),
    ]);
    assert.equal(out.unsupported.length, 0);
  });

  it('13. a classification matched by a regular expression', () => {
    const rules = rulesOf('IfcElement, classification=/Pr_.*/');
    assert.deepEqual(rules[1], Rule.classification('', 'matches', 'Pr_.*', 'regex'));
  });

  it('14. everything at once — all five rules kept, nothing reported', () => {
    assert.deepEqual(rulesOf(`IfcWall, IfcSlab, ! ${GUID}, material=concrete, /Pset_.*Common/.FireRating=2HR`), [
      Rule.ifcType([...WALLS, ...SLABS], 'in'),
      Rule.globalId([GUID], 'notIn'),
      Rule.material('eq', 'concrete'),
      prop('Pset_.*Common', 'FireRating', 'eq', '2HR', { setNameKind: 'regex' }),
    ]);
  });

  it('15. a `+` union produces TWO real groups, OR across them, AND within each (#4904)', () => {
    const out = adapt('IfcSlab, material=concrete + IfcDoor');
    assert.equal(out.unsupported.length, 0);
    assert.equal(out.groups.length, 2);
    assert.deepEqual(out.groups[0], {
      rules: [Rule.ifcType(SLABS, 'in'), Rule.material('eq', 'concrete')],
      combinator: 'AND',
    });
    assert.deepEqual(out.groups[1], { rules: [Rule.ifcType(DOORS, 'in')], combinator: 'AND' });
    // `rules`/`combinator` stay a convenience alias for group 0, for the one
    // caller (the builder's "add search query as rule" button) that only
    // ever edits a single active group and has no union concept.
    assert.deepEqual(out.rules, out.groups[0].rules);
  });

  it('16. a three-group union produces three real groups, none of them dropped', () => {
    const out = adapt(`IfcDoor, IfcWindow + IfcWall, IfcSlab, material=concrete + ${GUID}`);
    assert.equal(out.unsupported.length, 0);
    assert.equal(out.groups.length, 3);
    assert.deepEqual(out.groups[0].rules, [Rule.ifcType([...DOORS, 'IfcWindow', 'IfcWindowStandardCase'], 'in')]);
    assert.deepEqual(out.groups[1].rules, [
      Rule.ifcType([...WALLS, ...SLABS], 'in'),
      Rule.material('eq', 'concrete'),
    ]);
    assert.deepEqual(out.groups[2].rules, [Rule.globalId([GUID], 'in')]);
  });

  it('a `+` union refuses the WHOLE query when ANY group has an unsupported construct', () => {
    // `query:` is refused permanently (#4094 decision) — group 2 here can
    // never produce a rule, so the readable group 1 (`IfcWall`) must not be
    // applied alone: that would silently narrow what the union matches.
    const out = adapt('IfcWall + query:types.count=0');
    assert.equal(out.groups.length, 0);
    assert.deepEqual(out.rules, []);
    assert.equal(out.unsupported.length, 1);
    assert.match(out.unsupported[0] ?? '', /group 2 of 2/);
    assert.match(out.unsupported[0] ?? '', /query:types\.count=0/);
  });

  it('a single-group selector keeps the pre-#4904 partial-apply-and-warn behaviour', () => {
    // Not a union (one group only) — an unsupported construct inside it is
    // still applied-with-warning, the long-standing #4091 policy this test
    // pins so the `+`-union refusal above doesn't quietly widen to affect it.
    const out = adapt('IfcWall, query:types.count=0');
    assert.equal(out.groups.length, 1);
    assert.deepEqual(out.rules, [Rule.ifcType(WALLS, 'in')]);
    assert.equal(out.unsupported.length, 1);
    assert.match(out.unsupported[0] ?? '', /query:types\.count=0/);
  });

  it('17. location reaches a storey by name — and only that far, see filter-evaluate.test.ts', () => {
    assert.deepEqual(rulesOf('IfcPump, location="Level 3"'), [
      Rule.ifcType(['IfcPump'], 'in'),
      Rule.storey(['Level 3'], 'in'),
    ]);
  });
});

describe('selectorToFilterRules — operators and value shapes', () => {
  it('maps every property operator', () => {
    const cases: Array<[string, FilterRule]> = [
      ['A.B=x', prop('A', 'B', 'eq', 'x')],
      ['A.B!=x', prop('A', 'B', 'ne', 'x')],
      ['A.B*=x', prop('A', 'B', 'contains', 'x')],
      ['A.B!*=x', prop('A', 'B', 'notContains', 'x')],
      ['A.B>1', prop('A', 'B', 'gt', '1')],
      ['A.B>=1', prop('A', 'B', 'gte', '1')],
      ['A.B<1', prop('A', 'B', 'lt', '1')],
      ['A.B<=1', prop('A', 'B', 'lte', '1')],
    ];
    for (const [text, expected] of cases) assert.deepEqual(rulesOf(text), [expected], text);
  });

  it('maps every Name operator, regex included', () => {
    assert.deepEqual(rulesOf('Name!=D01'), [Rule.name('ne', 'D01')]);
    assert.deepEqual(rulesOf('Name*=Wand'), [Rule.name('contains', 'Wand')]);
    assert.deepEqual(rulesOf('Name!*=Wand'), [Rule.name('notContains', 'Wand')]);
    assert.deepEqual(rulesOf('Name!=/D[0-9]{2}/'), [Rule.name('notMatches', 'D[0-9]{2}', 'regex')]);
  });

  it('a Qto_ set with a numeric value becomes a quantity rule, not a property rule', () => {
    assert.deepEqual(
      rulesOf('Qto_WallBaseQuantities.NetVolume>1.5'),
      [qty('Qto_WallBaseQuantities', 'NetVolume', 'gt', 1.5)],
    );
    assert.deepEqual(
      rulesOf('/Qto_.*/.NetVolume>1.5'),
      [qty('Qto_.*', 'NetVolume', 'gt', 1.5, { setNameKind: 'regex' })],
    );
  });

  it('the Qto_ test is case-SENSITIVE, like every other one in the repo', () => {
    // `Qto_` is a buildingSMART prefix with a fixed spelling, and the six
    // other places that test for it (SDK, lists, ids, ifcx) all compare it
    // case-sensitively. A selector that answered differently for the same set
    // name would be a surface disagreeing with the rest of the app.
    assert.deepEqual(
      rulesOf('qto_wallbasequantities.NetVolume>1.5'),
      [prop('qto_wallbasequantities', 'NetVolume', 'gt', '1.5')],
    );
  });

  it('a regex naming quantity sets by ALTERNATION is a quantity rule too', () => {
    // `Qto_` opens an alternative here rather than the pattern, so a
    // starts-with test misses it and used to emit a property rule instead.
    assert.deepEqual(
      rulesOf('/(Qto_Wall|Qto_Slab)BaseQuantities/.NetVolume>1'),
      [qty('(Qto_Wall|Qto_Slab)BaseQuantities', 'NetVolume', 'gt', 1, { setNameKind: 'regex' })],
    );
  });

  it('a Qto_ term the quantity rule cannot carry is REPORTED, not routed to property sets', () => {
    // A property rule reads IFCPROPERTYSET rows and quantities live in their
    // own table, so each of these used to become a rule that could not match.
    // `= NULL` was worse than a miss: `isNotSet` against a set no property row
    // ever carries matched EVERY element in the model (#4091).
    for (const text of [
      'Qto_WallBaseQuantities.NetVolume=NULL',
      'Qto_WallBaseQuantities.NetVolume!=NULL',
      'Qto_WallBaseQuantities.NetVolume*=1',
      'Qto_WallBaseQuantities.Note=draft',
      '/Qto_.*/.NetVolume=/1.*/',
    ]) {
      const out = adapt(text);
      assert.deepEqual(out.rules, [], text);
      assert.equal(out.unsupported.length, 1, text);
      assert.match(out.unsupported[0] ?? '', /quantity table/, text);
    }
  });

  it('a quantity set with no Qto_ prefix is out of reach, and stays that way here', () => {
    // Revit IFC2x3 writes `BaseQuantities` and ArchiCAD writes
    // `ArchiCADQuantities`, neither carrying the prefix, so both stay property
    // rules against a table that holds no such row. Named in
    // docs/guide/selector-syntax.md rather than silently approximated; letting
    // property rules read quantity rows is #4094, and this pin turns red there.
    assert.deepEqual(rulesOf('BaseQuantities.NetVolume>1'), [prop('BaseQuantities', 'NetVolume', 'gt', '1')]);
  });

  it('a Pset_ set with a numeric value stays a property rule', () => {
    assert.deepEqual(
      rulesOf('Pset_WallCommon.ThermalTransmittance>1.5'),
      [prop('Pset_WallCommon', 'ThermalTransmittance', 'gt', '1.5')],
    );
  });

  it('PredefinedType maps onto its set rule', () => {
    assert.deepEqual(rulesOf('PredefinedType=SOLIDWALL'), [Rule.predefinedType(['SOLIDWALL'], 'in')]);
    assert.deepEqual(rulesOf('PredefinedType!=SOLIDWALL'), [Rule.predefinedType(['SOLIDWALL'], 'notIn')]);
  });

  it('classification != NULL is the presence check', () => {
    assert.deepEqual(rulesOf('classification != NULL'), [Rule.classification('', 'isSet', '')]);
  });

  it('a quoted value keeps its spaces and unescaped quotes', () => {
    assert.deepEqual(rulesOf('Name="Wand \\"A\\" 1"'), [Rule.name('eq', 'Wand "A" 1')]);
  });

  it('maps every generic-attribute operator, same ValueOp set a property term uses', () => {
    const cases: Array<[string, FilterRule]> = [
      ['Description=Foo', Rule.attribute('Description', 'eq', 'Foo')],
      ['Description!=Foo', Rule.attribute('Description', 'ne', 'Foo')],
      ['Description*=Foo', Rule.attribute('Description', 'contains', 'Foo')],
      ['Description!*=Foo', Rule.attribute('Description', 'notContains', 'Foo')],
      ['Tag>1', Rule.attribute('Tag', 'gt', '1')],
      ['Tag>=1', Rule.attribute('Tag', 'gte', '1')],
      ['Tag<1', Rule.attribute('Tag', 'lt', '1')],
      ['Tag<=1', Rule.attribute('Tag', 'lte', '1')],
      ['ObjectType=/Fire.*/', Rule.attribute('ObjectType', 'matches', 'Fire.*', 'regex')],
      ['ObjectType!=/Fire.*/', Rule.attribute('ObjectType', 'notMatches', 'Fire.*', 'regex')],
    ];
    for (const [text, expected] of cases) assert.deepEqual(rulesOf(text), [expected], text);
  });

  it('a generic attribute against NULL is presence, same as property', () => {
    assert.deepEqual(rulesOf('Description != NULL'), [Rule.attribute('Description', 'isSet', '')]);
    assert.deepEqual(rulesOf('Description = NULL'), [Rule.attribute('Description', 'isNotSet', '')]);
  });

  it('the schema decides the expansion', () => {
    const valuesFor = (schema: string): string[] => {
      const [rule] = rulesOf('IfcBuildingElement', schema);
      return rule && 'values' in rule ? rule.values : [];
    };
    // IFC2X3 parents IfcReinforcingBar under IfcBuildingElement; IFC4 moved it
    // out. The wrong table is a wrong answer, so the version has to reach
    // `expandTypes` rather than being left to the union fallback.
    assert.ok(valuesFor('IFC2X3').includes('IfcReinforcingBar'));
    assert.ok(!valuesFor('IFC4').includes('IfcReinforcingBar'));
  });
});

describe('selectorToFilterRules — nothing is dropped in silence', () => {
  const reported = (text: string): string[] => adapt(text).unsupported;

  it('an attribute other than Name / PredefinedType becomes a generic attribute rule', () => {
    assert.deepEqual(rulesOf('IfcWall, Description=Foo'), [
      Rule.ifcType(WALLS, 'in'),
      Rule.attribute('Description', 'eq', 'Foo'),
    ]);
  });

  it('GlobalId= and GlobalId!= reuse the same globalId rule the bare term builds', () => {
    // `GlobalId=X` parses as a generic attribute term, and the on-demand
    // extraction the attribute rule reads never surfaces GlobalId (it's
    // skipped as a structural/display attribute), so routing it through
    // `Rule.attribute` would silently match nothing. Routed through
    // `Rule.globalId` instead — the same rule kind, and the same
    // `globalIdOpMatches` evaluator, the bare-GlobalId literal already uses —
    // "=" and "!=" are exact-identity comparisons anyway, so this is not a
    // new matcher, just a second spelling reaching the existing one.
    assert.deepEqual(rulesOf(`GlobalId=${GUID}`), [Rule.globalId([GUID], 'in')]);
    assert.deepEqual(rulesOf(`GlobalId!=${GUID}`), [Rule.globalId([GUID], 'notIn')]);
  });

  it('GlobalId compared with anything other than = or != is reported, not approximated', () => {
    // A GlobalId is an exact 22-character identity, not text to search
    // within or order — "*=", ">", a regex, or NULL all imply a kind of
    // comparison `globalIdOpMatches` cannot express, so each is refused by
    // name rather than silently taking the wrong branch.
    for (const text of [`GlobalId*=${GUID}`, `GlobalId>${GUID}`, `GlobalId=/${GUID}/`, 'GlobalId=NULL']) {
      const out = adapt(text);
      assert.deepEqual(out.rules, [], text);
      assert.equal(out.unsupported.length, 1, text);
      assert.match(out.unsupported[0] ?? '', /GlobalId/, text);
    }
  });

  // Neither shape below was pinned before: two `GlobalId=` rules AND to
  // nothing, and mixing a bare term with a comparison also does, because
  // only the bare-term accumulator (`globalIdAdds`, see the header comment
  // above `readSelector`) unions — a `GlobalId=` comparison always lands in
  // the flat AND-combined `rules` array instead. That split mirrors
  // IfcOpenShell's own `util/selector.py` (v0.8.0): `entity()`/`instance()`
  // (class names, bare GUIDs) do `self.elements |= {...}` — additive — while
  // `attribute()`, what `GlobalId=X` parses to, does
  // `self.elements = set(filter(...))` — narrowing. The docs state the rule
  // directly: "class and instance filters are OR whereas other filters are
  // AND." A reader who only sees "two AND'd globalId rules always return
  // empty" could plausibly "fix" this into a union and silently break that
  // contract — these three cases pin the correct behaviour at both the rule
  // shape and the actual matched set, so such a change reddens here.
  it('two GlobalId= comparisons of different ids AND to nothing (attribute() narrows, does not union)', () => {
    const rules = rulesOf(`GlobalId=${GUID}, GlobalId=${GUID2}`);
    assert.deepEqual(rules, [Rule.globalId([GUID], 'in'), Rule.globalId([GUID2], 'in')]);

    const store = buildGlobalIdStore([GUID, GUID2]);
    assert.deepEqual(evaluateFilterRules('m1', store, rules, 'AND'), []);
  });

  it('a bare GlobalId (union-additive) AND a GlobalId= comparison (narrowing) of a different id also AND to nothing', () => {
    const rules = rulesOf(`${GUID}, GlobalId=${GUID2}`);
    // The bare term's rule lands in `head` (from `globalIdAdds`), the
    // comparison's rule lands in `rules` (from `adaptAttribute`) — two
    // separate entries in the flat AND-combined array, not one merged rule,
    // because only bare terms share the union accumulator.
    assert.deepEqual(rules, [Rule.globalId([GUID], 'in'), Rule.globalId([GUID2], 'in')]);

    const store = buildGlobalIdStore([GUID, GUID2]);
    assert.deepEqual(evaluateFilterRules('m1', store, rules, 'AND'), []);
  });

  it('two BARE GlobalId terms union into one rule and both match, unlike the two AND cases above', () => {
    const rules = rulesOf(`${GUID}, ${GUID2}`);
    // Both are `instance()`-shaped bare terms, so they fold into the SAME
    // `globalIdAdds` accumulator (test 4b already pins this shape) and come
    // out as one `Rule.globalId([A, B], 'in')` — OR-within-the-rule set
    // membership, not two AND'd single-id rules.
    assert.deepEqual(rules, [Rule.globalId([GUID, GUID2], 'in')]);

    const store = buildGlobalIdStore([GUID, GUID2]);
    const matched = evaluateFilterRules('m1', store, rules, 'AND').map((r) => r.globalId).sort();
    assert.deepEqual(matched, [GUID, GUID2].sort());
  });

  it('an unknown class name', () => {
    const out = adapt('IfcWaall');
    assert.deepEqual(out.rules, []);
    assert.match(out.unsupported[0] ?? '', /IfcWaall/);
  });

  it('an unknown class reads back with the "!" the user typed', () => {
    // Every other entry quotes `filter.text`, the exact source substring. This
    // one quoted `filter.name`, so `! IfcWaall` came back without its "!" and
    // the reader could not tell which of two terms was rejected.
    const out = adapt('IfcWall, ! IfcWaall');
    assert.deepEqual(out.rules, [Rule.ifcType(WALLS, 'in')]);
    assert.equal(out.unsupported.length, 1);
    assert.ok(out.unsupported[0]?.startsWith('"! IfcWaall"'), out.unsupported[0]);
  });

  it('parent= is a supported rule, not a refusal (#4903)', () => {
    const out = adapt('parent=Foo');
    assert.deepEqual(out.rules, [{ kind: 'parent', op: 'eq', value: 'Foo' }]);
    assert.deepEqual(out.unsupported, []);
  });

  it('query: is refused permanently, not "not supported yet" (#4094)', () => {
    assert.match(reported('query:types.count=0')[0] ?? '', /query:types\.count=0/);
    assert.match(reported('query:types.count=0')[0] ?? '', /deliberately out of scope/);
  });

  it('an operator the dimension cannot take', () => {
    assert.match(reported('Name>1')[0] ?? '', /Name>1/);
    assert.match(reported('location*=Level')[0] ?? '', /location\*=Level/);
    assert.match(reported('PredefinedType=/SOLID.*/')[0] ?? '', /regular expression/);
    assert.match(reported('Pset.Prop > NULL')[0] ?? '', /NULL/);
  });

  it('a regular expression JavaScript cannot compile is refused up front, not at match time', () => {
    const out = adapt('Name=/D[0-9/');
    assert.deepEqual(out.rules, []);
    assert.match(out.unsupported[0] ?? '', /not a valid regular expression/);
    // A pattern the RegExp constructor rejects would otherwise match nothing,
    // which reads exactly like a correct pattern with no hits.
    assert.match(out.unsupported[0] ?? '', /D\[0-9/);
  });

  it('an invalid regular expression in a property-set NAME is caught too', () => {
    assert.match(reported('/Pset_[/.FireRating=2HR')[0] ?? '', /not a valid regular expression/);
  });

  it('a regular expression JavaScript cannot compile is refused in parent= too (#4903)', () => {
    // Same guard as the Name= case above, exercised on adaptParent's own
    // regexProblem check rather than assuming the dimensions share coverage.
    const out = adapt('parent=/D[0-9/');
    assert.deepEqual(out.rules, []);
    assert.match(out.unsupported[0] ?? '', /not a valid regular expression/);
    assert.match(out.unsupported[0] ?? '', /D\[0-9/);
  });

  it('every unsupported entry quotes the text the user typed', () => {
    // Nothing is unsupported here any more — the GlobalId subtraction,
    // Description=x, type=WT01, parent=Foo AND the "+ IfcDoor" union all
    // become real rules/groups (#4094, #4903, #4904). Use a construct that
    // genuinely has no rule (`query:`) to keep this test meaningful.
    const out = adapt(`IfcWall, ! ${GUID}, type=WT01, parent=Foo, Description=x, query:types.count=0`);
    assert.equal(out.unsupported.length, 1);
    for (const entry of out.unsupported) {
      assert.match(entry, /^"/, `entry does not start with the quoted source: ${entry}`);
    }
  });
});


/**
 * The selector #4091 was reported with, pinned by name so it cannot regress
 * quietly. Two things had to be true for it to work: a class list hoists into
 * one expanded `in` rule, and a quoted property name is accepted after a
 * property set — which for the regex spelling it always was, and for the
 * literal spelling `Pset_BeamCommon."IsExternal"` it was not.
 */
describe('the reporter\'s selector (#4091)', () => {
  const SELECTOR =
    'IfcBeam, IfcColumn, IfcFooting, IfcMember, IfcPlate, IfcSlab, IfcStair, IfcWall, /Pset_.*Common/."Tragendes_Element" = TRUE';

  it('becomes one expanded type rule and one property rule, with nothing unsupported', () => {
    const out = adapt(SELECTOR);
    assert.deepEqual(out.unsupported, []);
    assert.equal(out.combinator, 'AND');
    assert.equal(out.rules.length, 2);

    const [types, property] = out.rules;
    assert.ok(types && types.kind === 'ifcType');
    assert.equal(types.op, 'in');
    assert.equal(types.values.length, 16);
    for (const name of ['IfcBeam', 'IfcColumn', 'IfcFooting', 'IfcMember', 'IfcPlate', 'IfcSlab', 'IfcStair', 'IfcWall']) {
      assert.ok(types.values.includes(name), `${name} missing from the expansion`);
    }
    // The expansion is the point: a file full of IfcBeamStandardCase answers.
    assert.ok(types.values.includes('IfcBeamStandardCase'));

    assert.deepEqual(
      property,
      prop('Pset_.*Common', 'Tragendes_Element', 'eq', 'TRUE', { setNameKind: 'regex' }),
    );
  });

  it('the property rule really reaches a German Pset_…Common set', () => {
    const rule = adapt(SELECTOR).rules[1];
    assert.ok(rule && rule.kind === 'property');
    assert.equal(
      matchPropertyRule(rule, [{ setName: 'Pset_BeamCommon', propertyName: 'Tragendes_Element', value: 'TRUE' }]),
      true,
    );
    assert.equal(
      matchPropertyRule(rule, [{ setName: 'Pset_BeamCommon', propertyName: 'Tragendes_Element', value: 'FALSE' }]),
      false,
    );
  });

  it('the same filter written with a LITERAL property set parses and adapts too', () => {
    assert.deepEqual(
      rulesOf('Pset_BeamCommon."Tragendes_Element" = TRUE'),
      [prop('Pset_BeamCommon', 'Tragendes_Element', 'eq', 'TRUE')],
    );
  });
});

/**
 * The AST's string/regex discriminator has to survive the adapter. Re-deriving
 * it from the rule's text downstream is #4091's own defect class — matched the
 * wrong thing, said nothing — moved one layer along.
 */
describe('selectorToFilterRules — a name or value keeps the kind the grammar gave it', () => {
  it('a QUOTED name that looks like a regex stays literal, and matches nothing else', () => {
    const [rule] = rulesOf('"/Wall/".FireRating=2HR');
    assert.deepEqual(rule, prop('/Wall/', 'FireRating', 'eq', '2HR'));
    assert.ok(rule && rule.kind === 'property');

    // Quoting is the grammar's only way to ask for a literal name. Read as a
    // pattern, `/Wall/` would swallow every set whose name contains "Wall".
    assert.equal(
      matchPropertyRule(rule, [{ setName: 'Pset_WallCommon', propertyName: 'FireRating', value: '2HR' }]),
      false,
    );
    assert.equal(
      matchPropertyRule(rule, [{ setName: '/Wall/', propertyName: 'FireRating', value: '2HR' }]),
      true,
    );
  });

  it('a regex VALUE containing an escaped slash keeps its slashes', () => {
    const [rule] = rulesOf('Name=/\\/tmp\\//');
    assert.deepEqual(rule, Rule.name('matches', '/tmp/', 'regex'));
    assert.ok(rule && rule.kind === 'name');

    // The source IS `/tmp/`, so the slashes are part of the pattern. Sniffed
    // for delimiters it would compile to `tmp` and match every name with
    // "tmp" anywhere in it.
    assert.equal(stringOpMatches(rule.op, 'C:/tmp/x', rule.value, rule.valueKind), true);
    assert.equal(stringOpMatches(rule.op, 'tmp', rule.value, rule.valueKind), false);
  });

  it('a regex property SET name is still a pattern, declared rather than spelled', () => {
    const [rule] = rulesOf('/Pset_.*Common/.FireRating=2HR');
    assert.deepEqual(rule, prop('Pset_.*Common', 'FireRating', 'eq', '2HR', { setNameKind: 'regex' }));
    assert.ok(rule && rule.kind === 'property');
    assert.equal(
      matchPropertyRule(rule, [{ setName: 'Pset_SlabCommon', propertyName: 'FireRating', value: '2HR' }]),
      true,
    );
  });

  it('a quoted VALUE spelled like a regex is compared as text', () => {
    const [rule] = rulesOf('Name="/D[0-9]/"');
    assert.deepEqual(rule, Rule.name('eq', '/D[0-9]/'));
    assert.ok(rule && rule.kind === 'name');
    assert.equal(stringOpMatches(rule.op, '/D[0-9]/', rule.value, rule.valueKind), true);
    assert.equal(stringOpMatches(rule.op, 'D01', rule.value, rule.valueKind), false);
  });
});
