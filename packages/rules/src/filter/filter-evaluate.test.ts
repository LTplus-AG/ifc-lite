/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'vitest';
import assert from 'node:assert';
import { StringTable, EntityTableBuilder } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { evaluateFilterRules, evaluateFilterRulesFederated, __internal } from './filter-evaluate.js';
import { evaluateFilterGroupsFederated } from './filter-evaluate-groups.js';
import { Rule } from './filter-rules.js';
import { readSubject } from './read-subject.js';

interface Row {
  expressId: number;
  type: string;
  globalId: string;
  name: string;
  description?: string;
  objectType?: string;
}

function buildStore(rows: Row[]): IfcDataStore {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(rows.length, strings);
  for (const r of rows) {
    builder.add(
      r.expressId,
      r.type,
      r.globalId,
      r.name,
      r.description ?? '',
      r.objectType ?? '',
      false,
      false,
    );
  }
  const entities = builder.build();
  // Populate byType so the prefilter has something to chew on. STEP
  // type names are stored UPPERCASE in this index — match the parser.
  const byType = new Map<string, number[]>();
  for (const r of rows) {
    const key = r.type.toUpperCase();
    let bucket = byType.get(key);
    if (!bucket) { bucket = []; byType.set(key, bucket); }
    bucket.push(r.expressId);
  }
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: rows.length,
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

const rows: Row[] = [
  { expressId: 10, type: 'IFCWALL',   globalId: '1abcdefghijklmnopqrstu', name: 'Wall-EXT-001' },
  { expressId: 20, type: 'IFCWALL',   globalId: '2abcdefghijklmnopqrstu', name: 'Wall-INT-002' },
  { expressId: 30, type: 'IFCDOOR',   globalId: '3abcdefghijklmnopqrstu', name: 'Door-A-201' },
  { expressId: 40, type: 'IFCSLAB',   globalId: '4abcdefghijklmnopqrstu', name: 'Slab-G-1' },
];

describe('evaluateFilterRules — column-only rules', () => {
  it('IfcType IN narrows to walls', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'])], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [10, 20]);
  });

  it('IfcType NOT IN excludes walls', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'], 'notIn')], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [30, 40]);
  });

  it('Name contains is case-insensitive', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.name('contains', 'EXT')], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId), [10]);
  });

  it('AND combinator narrows; OR widens', () => {
    const store = buildStore(rows);
    const andOut = evaluateFilterRules('m1', store, [
      Rule.ifcType(['IfcWall']),
      Rule.name('contains', 'EXT'),
    ], 'AND');
    assert.deepStrictEqual(andOut.map((r) => r.expressId), [10]);

    const orOut = evaluateFilterRules('m1', store, [
      Rule.ifcType(['IfcDoor']),
      Rule.name('contains', 'EXT'),
    ], 'OR');
    assert.deepStrictEqual(orOut.map((r) => r.expressId).sort(), [10, 30]);
  });

  it('respects candidateExpressIds (Tier-1 narrowing)', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'])], 'AND', {
      candidateExpressIds: [20, 30, 40],
    });
    assert.deepStrictEqual(out.map((r) => r.expressId), [20]);
  });

  it('honours the limit option', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'])], 'AND', { limit: 1 });
    assert.strictEqual(out.length, 1);
  });

  it('returns matching elements with model id and ifc type populated', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.name('eq', 'Door-A-201')], 'AND');
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].modelId, 'm1');
    assert.strictEqual(out[0].ifcType, 'IfcDoor');
    assert.strictEqual(out[0].globalId, '3abcdefghijklmnopqrstu');
    // `name` was previously unasserted here — buildResult() populating it
    // from getTypeName() instead of getName() survived every prior test.
    assert.strictEqual(out[0].name, 'Door-A-201');
  });

  it('skips the zero-padded expressId slot (guard clause on the raw column source)', () => {
    // Full-table iteration walks the raw expressId column, which can carry
    // zero-padded slots on real cache-loaded stores. `candidateExpressIds`
    // lets us plant a literal 0 without needing a padded EntityTable. A
    // phantom id-0 row resolves to getTypeName()==='Unknown' / getName()==='',
    // so a rule matching an empty name would wrongly include it if the
    // `if (!expressId) continue` guard were ever deleted.
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.name('eq', '')], 'AND', {
      candidateExpressIds: [0, 10, 20],
    });
    assert.deepStrictEqual(out, []);
  });
});

describe('evaluateFilterRules — globalId rule', () => {
  it('matches exactly the element with that GlobalId', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.globalId(['3abcdefghijklmnopqrstu'])], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId), [30]);
  });

  it('notIn excludes it and keeps the rest', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules('m1', store, [Rule.globalId(['3abcdefghijklmnopqrstu'], 'notIn')], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId).sort((a, b) => a - b), [10, 20, 40]);
  });

  it('several GlobalIds in one rule union, like ifcType values do', () => {
    const store = buildStore(rows);
    const out = evaluateFilterRules(
      'm1',
      store,
      [Rule.globalId(['1abcdefghijklmnopqrstu', '4abcdefghijklmnopqrstu'])],
      'AND',
    );
    assert.deepStrictEqual(out.map((r) => r.expressId).sort((a, b) => a - b), [10, 40]);
  });

  // WRONG-RESULT test, not a parses-without-error test: a case-FOLDING
  // implementation (the same `setOpMatches` every other set rule here uses)
  // would treat these two different GlobalIds as equal and match BOTH
  // elements instead of neither. GlobalId is a real IFC identity, unlike a
  // type or storey name, so folding case here is a correctness bug, not a
  // convenience.
  it('is case-SENSITIVE, unlike every other set rule (#4094)', () => {
    const store = buildStore([
      { expressId: 100, type: 'IFCWALL', globalId: 'AbCdEfGhIjKlMnOpQrStUv', name: 'Wall-Case-A' },
      { expressId: 200, type: 'IFCWALL', globalId: 'aBcDeFgHiJkLmNoPqRsTuV', name: 'Wall-Case-B' },
    ]);
    const out = evaluateFilterRules('m1', store, [Rule.globalId(['AbCdEfGhIjKlMnOpQrStUv'])], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId), [100]);
  });
});

describe('evaluateFilterRules — storey & predefinedType resolvers', () => {
  it('uses storeyNameOf when provided', () => {
    const store = buildStore(rows);
    const storeyByExpressId = new Map([[10, 'Level 1'], [20, 'Level 2'], [30, 'Level 1']]);
    const out = evaluateFilterRules('m1', store, [Rule.storey(['Level 1'])], 'AND', {
      storeyNameOf: (id) => storeyByExpressId.get(id) ?? '',
    });
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [10, 30]);
  });

  it('uses predefinedTypeOf when provided', () => {
    const store = buildStore(rows);
    const ptByExpressId = new Map([[10, 'SOLIDWALL'], [20, 'PARTITIONING'], [30, 'DOOR']]);
    const out = evaluateFilterRules('m1', store, [
      Rule.predefinedType(['SOLIDWALL']),
    ], 'AND', { predefinedTypeOf: (id) => ptByExpressId.get(id) ?? '' });
    assert.deepStrictEqual(out.map((r) => r.expressId), [10]);
  });

  // `IfcBuildingStorey.Name` is optional and not unique — two distinct
  // storeys in the SAME model routinely share a Name (duplicate "Level 1"
  // across wings, or a copy-paste authoring slip). HierarchyPanel mirrors
  // a storey click into a `Rule.storey` filter; before this fix it only
  // carried the Name, so clicking one "Level 1" silently pulled in every
  // other storey named "Level 1" too — not just the one the user clicked.
  it('a storey rule with exact refs matches only the clicked storey, not a same-named sibling', () => {
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 1' },
      { expressId: 700, type: 'IFCBUILDINGSTOREY', globalId: '7abcdefghijklmnopqrstu', name: 'Level 1' },
    ];
    const store = buildStore(storeyRows);
    (store as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([
        [500, [10, 30]], // Level 1 (east wing): Wall-EXT-001, Door-A-201
        [700, [20]],     // Level 1 (west wing, distinct storey, same Name): Wall-INT-002
      ]),
      elementToStorey: new Map<number, number>([[10, 500], [30, 500], [20, 700]]),
    };

    // RED (pre-fix behaviour, still exercised here as the legacy/manual
    // path): no refs -> matches by name alone -> both storeys' elements.
    const byName = evaluateFilterRules('m1', store, [Rule.storey(['Level 1'])], 'AND');
    assert.deepStrictEqual(byName.map((r) => r.expressId).sort(), [10, 20, 30]);

    // GREEN: refs scope the match to the exact (modelId, expressId) the
    // user clicked (storey 500), excluding storey 700's element (20)
    // even though it shares the Name.
    const byRef = evaluateFilterRules(
      'm1', store, [Rule.storey(['Level 1'], 'in', [{ modelId: 'm1', expressId: 500 }])], 'AND',
    );
    assert.deepStrictEqual(byRef.map((r) => r.expressId).sort(), [10, 30]);

    // A ref for a different model never matches here — no silent
    // cross-model name fallback once refs are present.
    const byOtherModelRef = evaluateFilterRules(
      'm1', store, [Rule.storey(['Level 1'], 'in', [{ modelId: 'm2', expressId: 500 }])], 'AND',
    );
    assert.deepStrictEqual(byOtherModelRef.map((r) => r.expressId), []);
  });

  // The pre-existing refs tests above never populate `bySpace` /
  // `getContainingSpace`, so they cannot see whether the exact-refs path
  // gets the same one-hop-through-a-space widening the Name-matching path
  // gets (`storeyIdOf`, shared by both). This fixture gives both storeys
  // a same-named "Level 3" sibling, each with its OWN space, so a
  // ref-matched element sitting in the WRONG sibling's space is a
  // wrong-result test, not a parses-without-error one.
  it('exact refs widen through a containing space too, and reject a same-named sibling storey\'s space (#4094)', () => {
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 3' },
      { expressId: 700, type: 'IFCBUILDINGSTOREY', globalId: '7abcdefghijklmnopqrstu', name: 'Level 3' },
      { expressId: 550, type: 'IFCSPACE', globalId: '5abcdefghijklmnopqrstv', name: 'Room-West' },
      { expressId: 750, type: 'IFCSPACE', globalId: '7abcdefghijklmnopqrstv', name: 'Room-East' },
      { expressId: 900, type: 'IFCPUMP', globalId: '9abcdefghijklmnopqrstu', name: 'Pump-West' },
      { expressId: 901, type: 'IFCPUMP', globalId: '9abcdefghijklmnopqrstv', name: 'Pump-East' },
    ];
    const store = buildStore(storeyRows);
    (store as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([
        [500, []],
        [700, []],
      ]),
      // Each space is itself mapped to its own storey — same shape
      // `SpatialHierarchyBuilder` produces for a real parse.
      elementToStorey: new Map<number, number>([[550, 500], [750, 700]]),
      bySpace: new Map<number, number[]>([
        [550, [900]],
        [750, [901]],
      ]),
      getContainingSpace: (expressId: number) => (expressId === 900 ? 550 : expressId === 901 ? 750 : undefined),
    };

    // Refs pin storey 500's "Level 3" — the pump in ITS space (550) should
    // widen in, the same-named sibling storey's pump (in space 750) must not.
    const byRef = evaluateFilterRules(
      'm1', store, [Rule.storey(['Level 3'], 'in', [{ modelId: 'm1', expressId: 500 }])], 'AND',
    );
    // Space 550 is itself on storey 500 (elementToStorey), so it matches as well;
    // OR, which skips the prefilter, already returned it (#11468).
    assert.deepStrictEqual(byRef.map((r) => r.expressId), [550, 900]);
    const byRefOr = evaluateFilterRules(
      'm1', store, [Rule.storey(['Level 3'], 'in', [{ modelId: 'm1', expressId: 500 }])], 'OR',
    );
    assert.deepStrictEqual(byRefOr.map((r) => r.expressId), [550, 900]);
  });
});

describe('evaluateFilterRulesFederated', () => {
  it('merges results from multiple models', async () => {
    const a = buildStore(rows);
    const b = buildStore([
      { expressId: 100, type: 'IFCWALL', globalId: 'aabcdefghijklmnopqrstu', name: 'Wall-B-1' },
    ]);
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }, { id: 'b', store: b }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
    );
    assert.strictEqual(out.length, 3);
    const modelIds = new Set(out.map((r) => r.modelId));
    assert.deepStrictEqual([...modelIds].sort(), ['a', 'b']);
  });

  it('caps total across federated models', async () => {
    const a = buildStore(rows);
    const b = buildStore(rows.map((r) => ({ ...r, expressId: r.expressId + 1000 })));
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }, { id: 'b', store: b }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      { limit: 3 },
    );
    assert.strictEqual(out.length, 3);
  });

  it('selects one exact model in a federation (#4019)', async () => {
    const a = buildStore(rows);
    const b = buildStore(rows.map((r) => ({ ...r, expressId: r.expressId + 1000 })));
    const progress: Array<[number, number]> = [];
    const out = await evaluateFilterRulesFederated(
      [
        { id: 'runtime-architecture', filterIdentity: 'Architecture.ifc:fingerprint-a', store: a },
        { id: 'runtime-structure', filterIdentity: 'Structure.ifc:fingerprint-b', store: b },
      ],
      [Rule.model(['Structure.ifc:fingerprint-b'])],
      'AND',
      { onProgress: (scanned, total) => progress.push([scanned, total]) },
    );
    assert.deepStrictEqual(new Set(out.map((r) => r.modelId)), new Set(['runtime-structure']));
    assert.deepStrictEqual(out.map((r) => r.expressId), [1010, 1020, 1030, 1040]);
    assert.deepStrictEqual(progress.at(-1), [4, 4], 'must not scan the rejected model');
  });

  it('survives runtime model-id changes while combining other rules (#4019)', async () => {
    const a = buildStore(rows);
    const b = buildStore(rows.map((r) => ({ ...r, expressId: r.expressId + 1000 })));
    const out = await evaluateFilterRulesFederated(
      [
        { id: 'new-runtime-a', filterIdentity: 'Architecture.ifc:fingerprint-a', store: a },
        { id: 'new-runtime-b', filterIdentity: 'Structure.ifc:fingerprint-b', store: b },
      ],
      [Rule.model(['Structure.ifc:fingerprint-b'], 'notIn'), Rule.ifcType(['IfcWall'])],
      'AND',
    );
    assert.deepStrictEqual(out.map((r) => [r.modelId, r.expressId]), [
      ['new-runtime-a', 10],
      ['new-runtime-a', 20],
    ]);
  });
});

describe('flattenPsets / matchPropertyRule', () => {
  it('stringifies booleans and numbers consistently', () => {
    const flat = __internal.flattenPsets([
      {
        name: 'Pset_WallCommon',
        properties: [
          { name: 'IsExternal', type: 0, value: true },
          { name: 'ThermalTransmittance', type: 0, value: 0.24 },
          { name: 'Reference', type: 0, value: 'EXT-A' },
          { name: 'Empty', type: 0, value: null },
        ],
      },
    ]);
    // Boolean renders as "True" — matching the property table / list
    // engine's display (`@ifc-lite/encoding`'s `parsePropertyValue`), not
    // a bespoke lowercase convention. `valueOpMatches`'s eq/ne stay
    // case-insensitive, so this doesn't change match outcomes.
    assert.deepStrictEqual(flat.map((r) => r.value), ['True', '0.24', 'EXT-A', '']);
  });

  it('matches isSet / isNotSet by (set, prop) presence only', () => {
    const flat = __internal.flattenPsets([
      { name: 'Pset_WallCommon', properties: [{ name: 'IsExternal', type: 0, value: true }] },
    ]);
    assert.strictEqual(
      __internal.matchPropertyRule(Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''), flat),
      true,
    );
    assert.strictEqual(
      __internal.matchPropertyRule(Rule.property('Pset_WallCommon', 'Missing', 'isSet', ''), flat),
      false,
    );
    assert.strictEqual(
      __internal.matchPropertyRule(Rule.property('Pset_WallCommon', 'Missing', 'isNotSet', ''), flat),
      true,
    );
  });

  it('keeps Rules presence semantics for missing, null and empty legacy List rows (#5894)', () => {
    const rows = __internal.flattenPsets([
      { name: 'Pset_WallCommon', properties: [{ name: 'FireRating', type: 0, value: null }] },
      { name: 'Pset_WallCommon', properties: [{ name: 'FireRating', type: 0, value: '' }] },
    ], true);
    const matches = (name: string, op: 'isSet' | 'isNotSet' | 'isNull' | 'isNotNull' | 'isNonEmpty') =>
      __internal.matchPropertyRule({ ...Rule.property('Pset_WallCommon', name, op, ''), legacyListFirst: true }, rows);
    assert.equal(matches('FireRating', 'isSet'), true, 'a null first value still occupies a property row');
    assert.equal(matches('FireRating', 'isNotSet'), false);
    assert.equal(matches('FireRating', 'isNull'), true);
    assert.equal(matches('FireRating', 'isNotNull'), true, 'a later non-null row is visible to Rules presence operators');
    assert.equal(matches('FireRating', 'isNonEmpty'), false, 'v1 exists still reads only the first scalar');
    assert.equal(matches('Missing', 'isNotSet'), true);
    assert.equal(matches('Missing', 'isNull'), true);
  });

  it('contains is case-insensitive over the stringified value', () => {
    const flat = __internal.flattenPsets([
      { name: 'Pset_WallCommon', properties: [{ name: 'Reference', type: 0, value: 'WALL-EXT-A' }] },
    ]);
    assert.strictEqual(
      __internal.matchPropertyRule(
        Rule.property('Pset_WallCommon', 'Reference', 'contains', 'ext'),
        flat,
      ),
      true,
    );
  });

  it('numeric value ops parse both sides; NaN fails closed', () => {
    const flat = __internal.flattenPsets([
      { name: 'Pset_WallCommon', properties: [{ name: 'U', type: 0, value: 0.24 }] },
    ]);
    assert.strictEqual(
      __internal.matchPropertyRule(Rule.property('Pset_WallCommon', 'U', 'lt', '0.3'), flat),
      true,
    );
    assert.strictEqual(
      __internal.matchPropertyRule(Rule.property('Pset_WallCommon', 'U', 'gt', 'abc'), flat),
      false,
    );
  });
});

describe('matchQuantityRule', () => {
  it('matches by (set, qty) with numeric op', () => {
    const flat = __internal.flattenQtys([
      { name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetSideArea', type: 0, value: 12.5 }] },
    ]);
    assert.strictEqual(
      __internal.matchQuantityRule(
        Rule.quantity('Qto_WallBaseQuantities', 'NetSideArea', 'gt', 10),
        flat,
      ),
      true,
    );
    assert.strictEqual(
      __internal.matchQuantityRule(
        Rule.quantity('Qto_WallBaseQuantities', 'Missing', 'gt', 10),
        flat,
      ),
      false,
    );
  });
});

describe('matchAttributeRule', () => {
  const attrs = [
    { name: 'Description', value: 'Fire-rated' },
    { name: 'ObjectType', value: 'Structural' },
    { name: 'Tag', value: 42 },
  ];

  it('matches by name (case-insensitive) and value', () => {
    assert.strictEqual(
      __internal.matchAttributeRule(Rule.attribute('Description', 'eq', 'fire-rated'), attrs),
      true,
    );
    assert.strictEqual(
      __internal.matchAttributeRule(Rule.attribute('description', 'eq', 'Fire-rated'), attrs),
      true,
    );
  });

  // WRONG-RESULT: a mutation that dropped the name filter (matched on value
  // alone) would let this pass against the wrong attribute.
  it('does not match a value under a different attribute name', () => {
    assert.strictEqual(
      __internal.matchAttributeRule(Rule.attribute('ObjectType', 'eq', 'Fire-rated'), attrs),
      false,
    );
  });

  it('isSet / isNotSet check presence by name only', () => {
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('Description', 'isSet', ''), attrs), true);
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('LongName', 'isSet', ''), attrs), false);
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('LongName', 'isNotSet', ''), attrs), true);
  });

  it('a numeric attribute value compares the same way a numeric property does', () => {
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('Tag', 'gt', '10'), attrs), true);
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('Tag', 'lt', '10'), attrs), false);
  });

  it('an absent attribute never matches a value comparison', () => {
    assert.strictEqual(__internal.matchAttributeRule(Rule.attribute('LongName', 'eq', ''), attrs), false);
  });
});

describe('materialNamesOf', () => {
  it('collects individual layer / constituent / list materials, not the layer-set name (#1462)', () => {
    const names = __internal.materialNamesOf({
      type: 'MaterialLayerSet',
      // The layer-set / usage name (Revit family+type) is excluded when the
      // element has sub-structure - it masked the real materials before. (#1366)
      name: 'Wall Buildup',
      layers: [
        { materialName: 'Concrete C30/37' },
        // The layer's own label ("Insulation Layer") is NOT a material name.
        { materialName: 'Rigid Insulation', name: 'Insulation Layer' },
      ],
      materials: [{ name: 'Steel S355' }],
    });
    assert.deepStrictEqual(names, [
      'Concrete C30/37',
      'Rigid Insulation',
      'Steel S355',
    ]);
  });
  it('falls back to the top-level name when the element has no sub-structure', () => {
    assert.deepStrictEqual(
      __internal.materialNamesOf({ type: 'Material', name: 'Concrete' }),
      ['Concrete'],
    );
  });
  it('returns [] for a null MaterialInfo (no association)', () => {
    assert.deepStrictEqual(__internal.materialNamesOf(null), []);
  });
});

describe('matchClassificationRule', () => {
  const refs = [
    { system: 'Uniclass 2015', identification: 'Pr_60_10_32', name: 'External wall' },
    { system: 'OmniClass', identification: '23-13 11 11', name: 'Walls' },
  ];
  it('isSet / isNotSet check presence, optionally scoped by system', () => {
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'isSet', ''), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('OmniClass', 'isSet', ''), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('SfB', 'isSet', ''), refs), false);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('SfB', 'isNotSet', ''), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'isNotSet', ''), []), true);
  });
  it('value ops match code (identification) OR name', () => {
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'contains', 'Pr_60'), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'contains', 'external'), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'eq', 'Pr_60_10_32'), refs), true);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'contains', 'Ss_'), refs), false);
  });
  it('system scope excludes refs from other systems', () => {
    // Pr_60 only exists in the Uniclass ref — scoping to OmniClass misses it.
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('OmniClass', 'contains', 'Pr_60'), refs), false);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('OmniClass', 'contains', '23-13'), refs), true);
  });
  it('an unresolved ref (server-parsed, no source bytes — #3948) is UNKNOWN, not absent: excluded from candidates entirely, so it never flips a negative op (#4930)', () => {
    const unresolvedOnly = [{ unresolved: true }];
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'ne', 'X'), unresolvedOnly), false);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'notContains', 'X'), unresolvedOnly), false);
    assert.strictEqual(__internal.matchClassificationRule(Rule.classification('', 'eq', 'X'), unresolvedOnly), false);
  });
});

describe('elevationOf + elevation rule', () => {
  function withHierarchy(store: IfcDataStore): IfcDataStore {
    // elementToStorey: 10,20 → storey 100 (z=0); 30 → storey 200 (z=3.5).
    // 40 is unplaced (no storey) → elevation null → never matches.
    (store as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      elementToStorey: new Map<number, number>([[10, 100], [20, 100], [30, 200]]),
      storeyElevations: new Map<number, number>([[100, 0], [200, 3.5]]),
    };
    return store;
  }

  it('resolves elevation from the element’s storey, null when unplaced', () => {
    const store = withHierarchy(buildStore(rows));
    assert.strictEqual(__internal.elevationOf(store, 10), 0);
    assert.strictEqual(__internal.elevationOf(store, 30), 3.5);
    assert.strictEqual(__internal.elevationOf(store, 40), null);
  });

  it('elevation > 3 matches only elements on the high storey', () => {
    const store = withHierarchy(buildStore(rows));
    const out = evaluateFilterRules('m1', store, [Rule.elevation('gt', 3)], 'AND');
    assert.deepStrictEqual(out.map((r) => r.expressId), [30]);
  });

  it('elevation rule excludes unplaced elements even with lte', () => {
    const store = withHierarchy(buildStore(rows));
    const out = evaluateFilterRules('m1', store, [Rule.elevation('lte', 100)], 'AND');
    // 10, 20 (z=0) and 30 (z=3.5) qualify; 40 (unplaced) is excluded.
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [10, 20, 30]);
  });
});

describe('evaluateFilterRulesFederated — per-model candidate narrowing', () => {
  it('candidateExpressIdsByModel narrows each model independently', async () => {
    const a = buildStore(rows);
    const b = buildStore([
      { expressId: 100, type: 'IFCWALL', globalId: 'aabcdefghijklmnopqrstu', name: 'Wall-B-1' },
      { expressId: 101, type: 'IFCDOOR', globalId: 'babcdefghijklmnopqrstu', name: 'Door-B-2' },
    ]);
    const candidatesByModel = new Map<string, Iterable<number>>([
      ['a', [10]],     // only Wall-EXT-001 from a
      ['b', [101]],    // only Door-B-2 from b
    ]);
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }, { id: 'b', store: b }],
      [Rule.ifcType(['IfcWall', 'IfcDoor'])],
      'AND',
      { candidateExpressIdsByModel: candidatesByModel },
    );
    // Two narrow hits — one wall from `a`, one door from `b`.
    assert.deepStrictEqual(
      out.map((r) => `${r.modelId}:${r.expressId}`).sort(),
      ['a:10', 'b:101'],
    );
  });

  it('an empty candidate set for a model yields zero results from that model (intersection semantics)', async () => {
    // Codex P1 invariant: a misspelt text query that produced zero
    // Tier-0/Tier-1 hits must NOT degrade to a full-table scan when
    // the user has structured rules. Empty Iterable per model ⇒ no rows.
    const a = buildStore(rows);
    const candidatesByModel = new Map<string, Iterable<number>>([['a', []]]);
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      { candidateExpressIdsByModel: candidatesByModel },
    );
    assert.deepStrictEqual(out, []);
  });

  it('materialises a Set candidate (not just Array) so progress reports a known total', async () => {
    // materialiseIterable() has an `instanceof Set` branch distinct from the
    // Array/ArrayLike fast-path exercised by every other federated test —
    // deleting that branch was previously invisible (falls back to the
    // streaming iterator branch, which is still correct, just reports
    // total = -1 instead of the real count).
    const a = buildStore(rows);
    const candidatesByModel = new Map<string, Iterable<number>>([['a', new Set([10, 20, 30])]]);
    let lastTotal = -999;
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      { candidateExpressIdsByModel: candidatesByModel, onProgress: (_s, total) => { lastTotal = total; } },
    );
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [10, 20]);
    // A materialised Set reports the real candidate count (3), not -1.
    assert.strictEqual(lastTotal, 3);
  });

  it('omitting the map keeps the legacy full-scan behaviour', async () => {
    const a = buildStore(rows);
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
    );
    assert.deepStrictEqual(out.map((r) => r.expressId).sort(), [10, 20]);
  });

  it('storeyNameOf / predefinedTypeOf flow through the federated wrapper', async () => {
    const a = buildStore(rows);
    const out = await evaluateFilterRulesFederated(
      [{ id: 'a', store: a }],
      [Rule.storey(['Level 1'])],
      'AND',
      { storeyNameOf: (id) => (id === 10 ? 'Level 1' : '') },
    );
    assert.deepStrictEqual(out.map((r) => r.expressId), [10]);
  });
});

describe('evaluateFilterRules — empty rules', () => {
  it('returns [] when rules is empty (matches Rust behaviour)', () => {
    const store = buildStore(rows);
    assert.deepStrictEqual(evaluateFilterRules('m1', store, [], 'AND'), []);
  });
});

// #4262 / #4292: `compileNameMatcher` (packages/lists/src/name-pattern.ts)
// now throws on a catastrophic-backtracking or over-length `/regex/`
// literal instead of hanging (via `@ifc-lite/regex-guard`). Neither
// `regexOpMatches` (filter-ops.ts) nor `nameMatches` (filter-match.ts) nor
// this file catches that throw — it is meant to propagate to the caller
// (SearchModal.filter.tsx's `runFilter`, `resolveClashSetFilter`,
// `entitiesMatchingActiveFilter`), which is where recoverability is proven
// (SearchModal.filter.wiring.test.tsx). These tests pin the CONTRACT this
// module hands its callers: ONE clean, named `Error` — not a hang, not a
// silent empty result, not an exception mid-scan — for both the sync and
// federated entries, and that an ordinary valid pattern is unaffected.
describe('evaluateFilterRules — unsafe /regex/ pattern (#4262 regex-guard)', () => {
  it('sync: throws one clean Error naming the pattern, rather than hanging or matching nothing', () => {
    const store = buildStore(rows);
    assert.throws(
      () => evaluateFilterRules('m1', store, [Rule.name('matches', '(a+)+$')], 'AND'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /rejected name pattern/);
        assert.match(err.message, /\(a\+\)\+\$/);
        return true;
      },
    );
  });

  it('federated: rejects with the same clean Error, not a hang or a swallowed empty result', async () => {
    const store = buildStore(rows);
    await assert.rejects(
      evaluateFilterRulesFederated([{ id: 'm1', store }], [Rule.name('matches', '(a+)+$')], 'AND'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /rejected name pattern/);
        return true;
      },
    );
  });

  it('an over-length pattern (>256 chars) is rejected the same way as a catastrophic shape', () => {
    const store = buildStore(rows);
    const tooLong = 'a'.repeat(300);
    assert.throws(
      () => evaluateFilterRules('m1', store, [Rule.name('matches', tooLong)], 'AND'),
      /rejected name pattern/,
    );
  });

  it('both directions: an ordinary valid pattern still filters correctly, unaffected by the guard', () => {
    const store = buildStore(rows);
    const byPrefix = evaluateFilterRules('m1', store, [Rule.name('matches', '^Wall-')], 'AND');
    assert.deepStrictEqual(byPrefix.map((r) => r.expressId).sort(), [10, 20]);

    const caseInsensitive = evaluateFilterRules(
      'm1', store, [Rule.name('matches', '/door-a-201/i')], 'AND',
    );
    assert.deepStrictEqual(caseInsensitive.map((r) => r.expressId), [30]);
  });
});

describe('orderRulesByCost — cheap-first reordering', () => {
  const order = __internal.orderRulesByCost;

  it('lifts cheap kinds (ifcType, name, storey) before expensive (property, quantity)', () => {
    const reordered = order([
      Rule.property('Pset_X', 'P', 'eq', 'v'),
      Rule.ifcType(['IfcWall']),
      Rule.quantity('Qto_X', 'Q', 'gt', 1),
      Rule.name('contains', 'wall'),
    ]);
    // Equal-cost rules retain their authored order — `ifcType` before
    // `name` because cost(ifcType)=0 < cost(name)=2.
    assert.deepStrictEqual(reordered.map((r) => r.kind), ['ifcType', 'name', 'property', 'quantity']);
  });

  // NOTE on what this can and cannot catch. `Array.prototype.sort` has been
  // stable BY SPECIFICATION since ES2019, so no fixture at any size can make
  // deleting the explicit `|| a.i - b.i` tie-break in orderRulesByCost fail —
  // equal-comparing elements keep their input order either way. This test
  // therefore does not guard the tie-break's existence; it guards its
  // DIRECTION, which is a real mutation (`b.i - a.i` reverses equal-cost rules
  // and reddens this assertion). The tie-break stays in production because it
  // states the intended ordering at the comparator rather than leaving it to
  // an implicit language guarantee — and because its direction is pinned here.
  it('keeps equal-cost rules in authored order, ascending by input index', () => {
    const a = Rule.name('contains', 'a');
    const b = Rule.name('contains', 'b');
    const reordered = order([a, b]);
    assert.strictEqual(reordered[0], a);
    assert.strictEqual(reordered[1], b);

    // Same guarantee when the sort actually has work to do: three equal-cost
    // `name` rules interleaved with cheaper and dearer kinds must come out in
    // authored order relative to one another, not merely undisturbed.
    const n1 = Rule.name('contains', '1');
    const n2 = Rule.name('contains', '2');
    const n3 = Rule.name('contains', '3');
    const mixed = order([
      Rule.property('Pset_X', 'P', 'eq', 'v'),
      n1,
      Rule.ifcType(['IfcWall']),
      n2,
      Rule.quantity('Qto_X', 'Q', 'gt', 1),
      n3,
    ]);
    assert.deepStrictEqual(
      mixed.map((r) => r.kind),
      ['ifcType', 'name', 'name', 'name', 'property', 'quantity'],
    );
    assert.deepStrictEqual(mixed.slice(1, 4), [n1, n2, n3]);
  });

  it('does not mutate the input array', () => {
    const input = [
      Rule.property('Pset_X', 'P', 'eq', 'v'),
      Rule.ifcType(['IfcWall']),
    ];
    const before = input.map((r) => r.kind);
    void order(input);
    assert.deepStrictEqual(input.map((r) => r.kind), before);
  });
});

describe('selectIterationSource — index prefilter (AND + op:in)', () => {
  const select = __internal.selectIterationSource;

  it('AND + ifcType op:in narrows to byType bucket(s)', () => {
    const store = buildStore(rows);
    const source = select(store, [Rule.ifcType(['IfcWall'])], 'AND', undefined);
    const ids = Array.from(source as Iterable<number>);
    // Bucket holds only the two walls — not the door / slab.
    assert.deepStrictEqual(ids.sort(), [10, 20]);
  });

  it('AND + multiple narrowing rules picks the smallest bucket', () => {
    const store = buildStore(rows);
    // ifcType {IfcWall} = 2 entries; ifcType {IfcDoor} = 1 entry.
    // The smaller of the two should be chosen as the iteration source.
    const source = select(
      store,
      [Rule.ifcType(['IfcWall']), Rule.ifcType(['IfcDoor'])],
      'AND',
      undefined,
    );
    const ids = Array.from(source as Iterable<number>);
    assert.deepStrictEqual(ids, [30]);
  });

  it('OR combinator skips the prefilter and falls back to the full table', () => {
    const store = buildStore(rows);
    const source = select(store, [Rule.ifcType(['IfcWall'])], 'OR', undefined);
    const ids = Array.from(source as Iterable<number>);
    // Generator over the full expressId column — all four entities.
    assert.deepStrictEqual(ids.sort(), [10, 20, 30, 40]);
  });

  it('notIn ops skip the prefilter (inverting a small set is still big)', () => {
    const store = buildStore(rows);
    const source = select(store, [Rule.ifcType(['IfcWall'], 'notIn')], 'AND', undefined);
    const ids = Array.from(source as Iterable<number>);
    // No bucket suggested → full-table iteration.
    assert.strictEqual(ids.length, 4);
  });

  it('explicit candidateExpressIds wins over the prefilter', () => {
    const store = buildStore(rows);
    const source = select(store, [Rule.ifcType(['IfcWall'])], 'AND', [99]);
    assert.deepStrictEqual(Array.from(source as Iterable<number>), [99]);
  });

  it('AND + storey op:in narrows via unionByStorey (previously untested — no fixture built a spatialHierarchy.byStorey bucket)', () => {
    // byStorey keys are storey expressIds; unionByStorey resolves each
    // storey's *name* via store.entities.getName(storeyId), so the storey
    // "entity" needs a real row too. Reuse expressId 40 (Slab) as a stand-in
    // storey id isn't valid — instead add a dedicated storey row via a
    // second builder pass through buildStore with an extra row.
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 1' },
      { expressId: 600, type: 'IFCBUILDINGSTOREY', globalId: '6abcdefghijklmnopqrstu', name: 'Level 2' },
    ];
    const s2 = buildStore(storeyRows);
    (s2 as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([
        [500, [10, 30]], // Level 1: Wall-EXT-001, Door-A-201
        [600, [20, 40]], // Level 2: Wall-INT-002, Slab-G-1
      ]),
    };
    const source = select(s2, [Rule.storey(['Level 1'])], 'AND', undefined);
    const ids = Array.from(source as Iterable<number>);
    // The prefilter must pick the Level-1 bucket, not fall through to a
    // full-table scan (which would also include the two storey rows).
    assert.deepStrictEqual(ids.sort(), [10, 30]);
  });

  it('storey refs scope the prefilter bucket to the exact ref\'d storey, even with a same-named sibling', () => {
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 1' },
      { expressId: 700, type: 'IFCBUILDINGSTOREY', globalId: '7abcdefghijklmnopqrstu', name: 'Level 1' },
    ];
    const s2 = buildStore(storeyRows);
    (s2 as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([
        [500, [10, 30]],
        [700, [20]],
      ]),
    };
    const source = select(
      s2, [Rule.storey(['Level 1'], 'in', [{ modelId: 'm1', expressId: 500 }])], 'AND', undefined, 'm1',
    );
    const ids = Array.from(source as Iterable<number>);
    assert.deepStrictEqual(ids.sort(), [10, 30]);
  });

  // The test above never populates `bySpace`, so it cannot see whether
  // `unionByStorey`'s ref-branch calls `spaceElementsOfStorey` at all — it
  // only proves the guard doesn't crash. This fixture gives the ref'd
  // storey (500) a space-contained element (900) AND gives its same-named
  // sibling (700) its own space-contained element (901), so a bucket that
  // widened through the wrong sibling's space would be a wrong-result
  // failure, not a silent pass.
  it('unionByStorey ref-branch widens through the ref\'d storey\'s own space, not a same-named sibling\'s (#4094)', () => {
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 3' },
      { expressId: 700, type: 'IFCBUILDINGSTOREY', globalId: '7abcdefghijklmnopqrstu', name: 'Level 3' },
      { expressId: 550, type: 'IFCSPACE', globalId: '5abcdefghijklmnopqrstv', name: 'Room-West' },
      { expressId: 750, type: 'IFCSPACE', globalId: '7abcdefghijklmnopqrstv', name: 'Room-East' },
      { expressId: 900, type: 'IFCPUMP', globalId: '9abcdefghijklmnopqrstu', name: 'Pump-West' },
      { expressId: 901, type: 'IFCPUMP', globalId: '9abcdefghijklmnopqrstv', name: 'Pump-East' },
    ];
    const s2 = buildStore(storeyRows);
    (s2 as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([
        [500, []],
        [700, []],
      ]),
      elementToStorey: new Map<number, number>([[550, 500], [750, 700]]),
      bySpace: new Map<number, number[]>([
        [550, [900]],
        [750, [901]],
      ]),
    };
    const source = select(
      s2, [Rule.storey(['Level 3'], 'in', [{ modelId: 'm1', expressId: 500 }])], 'AND', undefined, 'm1',
    );
    const ids = Array.from(source as Iterable<number>);
    // The space itself (550) resolves to storey 500 through elementToStorey, so the
    // per-entity check matches it and the bucket must hold it too (#11468).
    assert.deepStrictEqual(ids.sort(), [550, 900]);
  });

  it('unionByStorey holds every element elementToStorey puts on the storey, nested-space elements and parts included (#11468)', () => {
    const storeyRows = [
      ...rows,
      { expressId: 500, type: 'IFCBUILDINGSTOREY', globalId: '5abcdefghijklmnopqrstu', name: 'Level 3' },
      { expressId: 901, type: 'IFCFURNITURE', globalId: '9abcdefghijklmnopqrstw', name: 'Chair' },
      { expressId: 902, type: 'IFCBUILDINGELEMENTPART', globalId: '9abcdefghijklmnopqrstx', name: 'Part' },
    ];
    const s2 = buildStore(storeyRows);
    // 901 sits in a space nested in another space on 500, and 902 is its part:
    // neither is in byStorey or reachable through bySpace in one hop.
    (s2 as unknown as { spatialHierarchy: unknown }).spatialHierarchy = {
      byStorey: new Map<number, number[]>([[500, []]]),
      elementToStorey: new Map<number, number>([[901, 500], [902, 500]]),
      bySpace: new Map<number, number[]>(),
    };
    const ids = Array.from(select(s2, [Rule.storey(['Level 3'], 'in')], 'AND', undefined, 'm1') as Iterable<number>);
    assert.deepStrictEqual(ids.sort(), [901, 902]);
  });
});

describe('evaluateFilterRulesFederated — large-model scaling', () => {
  // Synthetic 50K-entity store: 200 walls in a sea of slabs. The
  // prefilter MUST narrow the scan to the wall bucket (≤ 200 entities)
  // rather than walking the full table — otherwise huge models would
  // freeze the main thread on Fast Run, which is the AGENTS.md §2 trap
  // this whole module is built to avoid.
  it('AND + ifcType prefilter scans only the bucket on a 50K-entity model', async () => {
    const big: Row[] = [];
    for (let i = 0; i < 50_000; i++) {
      big.push({
        expressId: i + 1,
        type: i % 250 === 0 ? 'IFCWALL' : 'IFCSLAB',
        globalId: `${String(i).padStart(22, '0')}`.slice(0, 22),
        name: `entity-${i}`,
      });
    }
    const store = buildStore(big);
    let lastTotal = 0;
    const out = await evaluateFilterRulesFederated(
      [{ id: 'm', store }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      {
        chunkSize: 1_000,
        onProgress: (_scanned, total) => { lastTotal = total; },
      },
    );
    // 50_000 / 250 = 200 walls.
    assert.strictEqual(out.length, 200);
    // Progress total is the SCAN size (the bucket, not the full table).
    // Without the prefilter this would have been 50_000.
    assert.strictEqual(lastTotal, 200);
  });

  it('OR mode falls back to full scan (prefilter is unsafe under OR)', async () => {
    const big: Row[] = [];
    for (let i = 0; i < 1_000; i++) {
      big.push({
        expressId: i + 1,
        type: i % 100 === 0 ? 'IFCWALL' : 'IFCSLAB',
        globalId: `${String(i).padStart(22, '0')}`.slice(0, 22),
        name: i === 0 ? 'special' : `entity-${i}`,
      });
    }
    const store = buildStore(big);
    let lastTotal = 0;
    const out = await evaluateFilterRulesFederated(
      [{ id: 'm', store }],
      [Rule.ifcType(['IfcWall']), Rule.name('eq', 'special')],
      'OR',
      {
        chunkSize: 100,
        onProgress: (_scanned, total) => { lastTotal = total; },
      },
    );
    // 10 walls + 1 special = 10 results (the 'special' wall is also in
    // the wall bucket, so it counts once via dedupe of the OR — but
    // the evaluator doesn't dedupe; it just scans, which produces 10
    // hits since 'special' IS one of the walls). Either way the test
    // verifies OR scans the full table.
    assert.strictEqual(out.length, 10);
    assert.strictEqual(lastTotal, 1_000);
  });
});

describe('evaluateFilterRulesFederated — async chunking, abort, progress', () => {
  it('reports onProgress with monotonically growing scanned counter', async () => {
    const store = buildStore(rows);
    const ticks: Array<{ scanned: number; total: number }> = [];
    await evaluateFilterRulesFederated(
      [{ id: 'm', store }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      {
        chunkSize: 1,
        onProgress: (scanned, total) => { ticks.push({ scanned, total }); },
      },
    );
    // First tick is the initial 0/total emission; subsequent ticks
    // monotonically grow; final tick equals total.
    assert.ok(ticks.length >= 2, `expected ≥2 progress ticks, got ${ticks.length}`);
    assert.strictEqual(ticks[0].scanned, 0);
    for (let i = 1; i < ticks.length; i++) {
      assert.ok(
        ticks[i].scanned >= ticks[i - 1].scanned,
        `progress regressed from ${ticks[i - 1].scanned} → ${ticks[i].scanned}`,
      );
    }
  });

  it('honours AbortSignal at chunk boundaries', async () => {
    const store = buildStore(rows);
    const controller = new AbortController();
    // Abort before the first await — the evaluator's chunk-boundary
    // check fires after the first chunk completes.
    controller.abort();
    let threwAbort = false;
    try {
      await evaluateFilterRulesFederated(
        [{ id: 'm', store }],
        [Rule.ifcType(['IfcWall'])],
        'AND',
        { chunkSize: 1, signal: controller.signal },
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') threwAbort = true;
      else throw err;
    }
    assert.ok(threwAbort, 'expected AbortError when signal is pre-aborted');
  });

  it('limit short-circuits the run before scanning the rest', async () => {
    const store = buildStore(rows);
    let lastScanned = 0;
    const out = await evaluateFilterRulesFederated(
      [{ id: 'm', store }],
      [Rule.ifcType(['IfcWall'])],
      'AND',
      {
        limit: 1,
        chunkSize: 1,
        onProgress: (scanned) => { lastScanned = scanned; },
      },
    );
    assert.strictEqual(out.length, 1);
    // We should have stopped before scanning all four entities.
    assert.ok(lastScanned < rows.length, `expected early termination, scanned ${lastScanned}`);
  });
});

/**
 * How far does a `storey` rule reach? — the question the IfcOpenShell
 * selector's `location="Level 3"` asks, and the one #4091's docs page has to
 * answer without guessing.
 *
 * The page says `location=` matches an element contained directly OR
 * INDIRECTLY in a spatial element of that name, and gives `IfcPump,
 * location="Level 3"` for a pump sitting in a space on Level 3. ifc-lite's
 * `storey` rule reads `spatialHierarchy.elementToStorey`, which is a different
 * map, so the answer is measured here against a REAL parse rather than
 * reasoned about: a pump in a space, a wall directly in the storey, one
 * `Rule.storey(['Level 3'])`, and whatever comes back is what the docs matrix
 * says.
 */
const SPATIAL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCSITE('0Site00000000000000001',$,'Site',$,$,#40,$,$,.ELEMENT.,$,$,$,$,$);
#42= IFCBUILDING('0Bldg00000000000000001',$,'Building',$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCBUILDINGSTOREY('0Storey00000000000001',$,'Level 3',$,$,#40,$,$,.ELEMENT.,9.);
#44= IFCSPACE('0Space000000000000001',$,'Room 301',$,$,#40,$,$,.ELEMENT.,.INTERNAL.,$);
#45= IFCBUILDINGSTOREY('0Storey00000000000002',$,'Level 4',$,$,#40,$,$,.ELEMENT.,12.);
#46= IFCSPACE('0Space000000000000002',$,'Room 401',$,$,#40,$,$,.ELEMENT.,.INTERNAL.,$);
#50= IFCPUMP('0Pump0000000000000001',$,'Pump-01',$,$,#40,$,'tag',$);
#51= IFCWALL('0Wall0000000000000001',$,'Wall-01',$,$,#40,$,'tag',$);
#52= IFCPUMP('0Pump0000000000000002',$,'Pump-02',$,$,#40,$,'tag',$);
#53= IFCWALL('0Wall0000000000000002',$,'Wall-02',$,$,#40,$,'tag',$);
#60= IFCRELAGGREGATES('0Agg00000000000000001',$,$,$,#1,(#41));
#61= IFCRELAGGREGATES('0Agg00000000000000002',$,$,$,#41,(#42));
#62= IFCRELAGGREGATES('0Agg00000000000000003',$,$,$,#42,(#43,#45));
#63= IFCRELAGGREGATES('0Agg00000000000000004',$,$,$,#43,(#44));
#64= IFCRELAGGREGATES('0Agg00000000000000005',$,$,$,#45,(#46));
#70= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont0000000000000001',$,$,$,(#50),#44);
#71= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont0000000000000002',$,$,$,(#51),#43);
#72= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont0000000000000003',$,$,$,(#52),#46);
#73= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont0000000000000004',$,$,$,(#53),#45);
ENDSEC;
END-ISO-10303-21;
`;

const PUMP_IN_SPACE = 50;       // in space 44, which is on Level 3
const WALL_IN_STOREY = 51;      // directly in Level 3
const PUMP_IN_OTHER_SPACE = 52; // in space 46, which is on Level 4
const WALL_IN_OTHER_STOREY = 53; // directly in Level 4
const SPACE_ON_LEVEL_3 = 44;
const STOREY_LEVEL_3 = 43;

async function parseSpatialStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(SPATIAL_IFC);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

describe('#5249 live filter enumeration', () => {
  it('omits a deleted wall, moves a retyped wall to the door bucket, and includes a created wall', async () => {
    const store = await parseSpatialStore();
    const mutationView = new MutablePropertyView(null, 'm1');
    mutationView.setExpressIdWatermark(100);
    mutationView.deleteEntity(WALL_IN_STOREY);
    mutationView.setEntityType(WALL_IN_OTHER_STOREY, 'IfcDoor', undefined, 'IfcWall');
    const globalId = '0CreatedWall0000000001';
    const created = mutationView.createEntity('IfcWall', [globalId, '$', 'New wall', '$', '$', '#40', '$', 'tag', '$']);
    const models = [{ id: 'm1', store, mutationView }];

    const walls = await evaluateFilterRulesFederated(models, [Rule.ifcType(['IfcWall'])], 'AND');
    assert.deepStrictEqual(walls.map(({ expressId }) => expressId), [created.expressId]);
    assert.deepStrictEqual(walls.map(({ ifcType, name, globalId: id }) => [ifcType, name, id]),
      [['IfcWall', 'New wall', globalId]]);

    const doors = await evaluateFilterRulesFederated(models, [Rule.ifcType(['IfcDoor'])], 'AND');
    assert.deepStrictEqual(doors.map(({ expressId, ifcType }) => [expressId, ifcType]),
      [[WALL_IN_OTHER_STOREY, 'IfcDoor']]);

    const grouped = await evaluateFilterGroupsFederated(models, [
      { rules: [Rule.ifcType(['IfcWall'])], combinator: 'AND' },
      { rules: [Rule.ifcType(['IfcDoor'])], combinator: 'AND' },
    ]);
    assert.deepStrictEqual(grouped.map(({ expressId, ifcType }) => [expressId, ifcType]),
      [[created.expressId, 'IfcWall'], [WALL_IN_OTHER_STOREY, 'IfcDoor']]);

    const byGlobalId = await evaluateFilterRulesFederated(models, [Rule.globalId([globalId])], 'AND');
    assert.deepStrictEqual(byGlobalId.map(({ expressId }) => expressId), [created.expressId]);

    const byNameAndTag = await evaluateFilterRulesFederated(models,
      [Rule.name('eq', 'New wall'), Rule.attribute('Tag', 'eq', 'tag')], 'AND');
    assert.deepStrictEqual(byNameAndTag.map(({ expressId }) => expressId), [created.expressId]);

    const all = await evaluateFilterRulesFederated(models, [Rule.model(['m1'])], 'AND');
    const sourceRows = Array.from(store.entities.expressId).filter((id) => id !== 0 && id !== WALL_IN_STOREY);
    assert.deepStrictEqual(all.map(({ expressId }) => expressId).sort((a, b) => a - b),
      [...sourceRows, created.expressId].sort((a, b) => a - b),
      'the full scan keeps the EntityTable domain without duplicate rows');
  });

  it('uses the effective class and relaid root attributes of a created, retyped entity', async () => {
    const store = await parseSpatialStore();
    const mutationView = new MutablePropertyView(null, 'm1');
    mutationView.setExpressIdWatermark(100);
    const created = mutationView.createEntity('IfcDoor',
      ['0CreatedDoor0000000001', '$', 'Door becoming wall', '$', '$', '#40', '$', 'tag', '$']);
    mutationView.setEntityType(created.expressId, 'IfcWall');

    const walls = await evaluateFilterRulesFederated([{ id: 'm1', store, mutationView }],
      [Rule.ifcType(['IfcWall']), Rule.name('eq', 'Door becoming wall')], 'AND');
    assert.deepStrictEqual(walls.map(({ expressId, ifcType, globalId }) => [expressId, ifcType, globalId]),
      [[created.expressId, 'IfcWall', '0CreatedDoor0000000001']]);
  });
});

describe('storey rule reach — what location="Level 3" resolves to (#4091, #4094)', () => {
  it('the fixture really holds a pump in a space and a wall in the storey, on two storeys', async () => {
    const store = await parseSpatialStore();
    const ids = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcPump', 'IfcWall'])], 'AND')
      .map((e) => e.expressId).sort((a, b) => a - b);
    assert.deepStrictEqual(ids, [PUMP_IN_SPACE, WALL_IN_STOREY, PUMP_IN_OTHER_SPACE, WALL_IN_OTHER_STOREY]);
    assert.strictEqual(store.spatialHierarchy?.getContainingSpace(PUMP_IN_SPACE), SPACE_ON_LEVEL_3);
  });

  it('MEASURED: a storey rule matches the directly-contained wall', async () => {
    const store = await parseSpatialStore();
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall']), Rule.storey(['Level 3'])], 'AND');
    assert.deepStrictEqual(out.map((e) => e.expressId), [WALL_IN_STOREY]);
  });

  it('MEASURED: it now reaches the pump one level down, inside the space (#4094)', async () => {
    const store = await parseSpatialStore();
    const out = evaluateFilterRules(
      'm1',
      store,
      [Rule.ifcType(['IfcPump']), Rule.storey(['Level 3'])],
      'AND',
    );
    // IfcOpenShell example 17: a pump inside a space on Level 3 answers
    // location="Level 3". The parser now maps an element contained in a space
    // to the space's storey too, so the filter-local hop is no longer the only
    // route (#11468).
    assert.deepStrictEqual(out.map((e) => e.expressId), [PUMP_IN_SPACE]);
    assert.strictEqual(store.spatialHierarchy?.elementToStorey.get(PUMP_IN_SPACE), STOREY_LEVEL_3);
  });

  it('MEASURED: the space itself IS mapped to its storey', async () => {
    const store = await parseSpatialStore();
    assert.strictEqual(store.spatialHierarchy?.elementToStorey.get(SPACE_ON_LEVEL_3), STOREY_LEVEL_3);
  });

  it('the hop does NOT leak another storey\'s space-contained elements (#4094)', async () => {
    const store = await parseSpatialStore();
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcPump', 'IfcWall']), Rule.storey(['Level 3'])], 'AND')
      .map((e) => e.expressId).sort((a, b) => a - b);
    // Pump-02 sits in Room 401 on Level 4 and Wall-02 directly on Level 4:
    // a hop that resolved "any space" rather than "a space on THIS storey"
    // would pull both in.
    assert.deepStrictEqual(out, [PUMP_IN_SPACE, WALL_IN_STOREY]);
  });

  it('the widened rule still matches the other storey on its own name (#4094)', async () => {
    const store = await parseSpatialStore();
    const out = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcPump', 'IfcWall']), Rule.storey(['Level 4'])], 'AND')
      .map((e) => e.expressId).sort((a, b) => a - b);
    assert.deepStrictEqual(out, [PUMP_IN_OTHER_SPACE, WALL_IN_OTHER_STOREY]);
  });

  it('a storey name nothing sits on returns [], not the whole model (#4659)', async () => {
    const store = await parseSpatialStore();
    const unfiltered = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcPump', 'IfcWall'])], 'AND');
    assert.strictEqual(unfiltered.length, 4, 'the no-filter case is non-empty, so [] below is a real narrowing');
    const out = evaluateFilterRules('m1', store, [Rule.storey(['Level 9'])], 'AND');
    assert.deepStrictEqual(out.map((e) => e.expressId), []);
  });
});

/**
 * `attribute` rule end-to-end against a REAL parse: `Description` /
 * `ObjectType` are read from the source buffer through
 * `extractAllEntityAttributes`, the same on-demand extraction the IDS
 * attribute facet uses (#4094). Two walls, one with a Description and one
 * without, so a wrong implementation that matched on presence-of-any-value
 * (or ignored the attribute name) would return the wrong SET, not just fail
 * to parse.
 */
const ATTRIBUTE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#50= IFCWALL('0WallFireRated000000001',$,'Wall-A','Fire-rated','Structural',#40,$,$,$);
#51= IFCWALL('0WallPlain00000000000001',$,'Wall-B',$,$,#40,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

async function parseAttributeStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(ATTRIBUTE_IFC);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

describe('evaluateFilterRules — attribute rule against a REAL parse (#4094)', () => {
  it('a Description set on one wall and not the other distinguishes them', async () => {
    // Scoped to IfcWall: the fixture's non-wall entities (project, units,
    // placement, …) ALSO lack a Description, so an unscoped isNotSet would
    // correctly match them too — that's the rule working, not a defect, but
    // it makes a bad wrong-result test. Scoping to IfcWall is what makes
    // "distinguishes Wall-A from Wall-B" the actual claim being measured.
    const store = await parseAttributeStore();
    const withDesc = evaluateFilterRules(
      'm1', store, [Rule.ifcType(['IfcWall']), Rule.attribute('Description', 'isSet', '')], 'AND',
    );
    assert.deepStrictEqual(withDesc.map((e) => e.expressId), [50]);
    const withoutDesc = evaluateFilterRules(
      'm1', store, [Rule.ifcType(['IfcWall']), Rule.attribute('Description', 'isNotSet', '')], 'AND',
    );
    assert.deepStrictEqual(withoutDesc.map((e) => e.expressId), [51]);
  });

  it('Description eq / ObjectType eq read the RIGHT attribute, not just any set value', async () => {
    const store = await parseAttributeStore();
    const byDescription = evaluateFilterRules('m1', store, [Rule.attribute('Description', 'eq', 'Fire-rated')], 'AND');
    assert.deepStrictEqual(byDescription.map((e) => e.expressId), [50]);
    const byObjectType = evaluateFilterRules('m1', store, [Rule.attribute('ObjectType', 'eq', 'Structural')], 'AND');
    assert.deepStrictEqual(byObjectType.map((e) => e.expressId), [50]);
    // Cross-checks that a "match on value alone" mutation would fail: the
    // Description VALUE does not satisfy an ObjectType comparison.
    const crossed = evaluateFilterRules('m1', store, [Rule.attribute('ObjectType', 'eq', 'Fire-rated')], 'AND');
    assert.deepStrictEqual(crossed, []);
  });

  it('Name eq distinguishes Wall-A from Wall-B through the SAME attribute-extraction path', async () => {
    // Not a Name rule (that reads a different column) — an ATTRIBUTE rule
    // named "Name", proving the generic path reaches a real per-entity value
    // and not just a fixed set of presence checks.
    const store = await parseAttributeStore();
    const out = evaluateFilterRules('m1', store, [Rule.attribute('Name', 'eq', 'Wall-A')], 'AND');
    assert.deepStrictEqual(out.map((e) => e.expressId), [50]);
  });

  it('a made-up attribute name never matches (adapt-time name validity is not checked)', async () => {
    const store = await parseAttributeStore();
    const out = evaluateFilterRules('m1', store, [Rule.attribute('NoSuchAttribute', 'isSet', '')], 'AND');
    assert.deepStrictEqual(out, []);
  });
});

/**
 * `material=` reads IfcMaterial.Category as well as Name (#4094): IfcOpenShell's
 * grammar has no separate `material.category=` facet — a bare `material=`
 * term is meant to match either surface, and the adapter's comment used to say
 * ifc-lite did not read Category yet. Three walls so a wrong implementation
 * (matching Category unconditionally, or only when Name is absent) returns
 * the wrong SET, not just an empty one:
 *  - Wall-A: material Name "Fired Clay Brick", Category "Masonry" — matches
 *    a `material=Masonry` filter ONLY through Category.
 *  - Wall-B: material Name "Structural Steel", no Category — still matches
 *    by Name, proving the widening is additive, not a Name→Category swap.
 *  - Wall-C: material Name "Timber Cladding", Category "Wood" — must NOT
 *    match `material=Masonry` through either surface, so a fixture that
 *    could pass by matching everything with a Category is ruled out.
 */
const MATERIAL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000002',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#50= IFCWALL('0WallByCateg000000001',$,'Wall-A',$,$,#40,$,$,$);
#51= IFCWALL('0WallByName0000000001',$,'Wall-B',$,$,#40,$,$,$);
#52= IFCWALL('0WallNoMatch000000001',$,'Wall-C',$,$,#40,$,$,$);
#60= IFCMATERIAL('Fired Clay Brick',$,'Masonry');
#61= IFCMATERIAL('Structural Steel',$,$);
#62= IFCMATERIAL('Timber Cladding',$,'Wood');
#70= IFCRELASSOCIATESMATERIAL('0Rel00000000000000001',$,$,$,(#50),#60);
#71= IFCRELASSOCIATESMATERIAL('0Rel00000000000000002',$,$,$,(#51),#61);
#72= IFCRELASSOCIATESMATERIAL('0Rel00000000000000003',$,$,$,(#52),#62);
ENDSEC;
END-ISO-10303-21;
`;

const WALL_BY_CATEGORY = 50;
const WALL_BY_NAME = 51;
const WALL_NO_MATCH = 52;

async function parseMaterialStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(MATERIAL_IFC);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

describe('evaluateFilterRules — material rule matches Category as well as Name (#4094)', () => {
  it('reads edited material assignments without changing validation against the file', async () => {
    const store = await parseMaterialStore();
    const mutationView = new MutablePropertyView(store.properties ?? null, 'm1');
    mutationView.setPositionalAttribute(70, 5, '#61');
    const ctx = { store, expressId: WALL_BY_CATEGORY };
    assert.deepStrictEqual(readSubject({ kind: 'material' }, { ...ctx, mutationView }).values, ['Structural Steel']);
    assert.deepStrictEqual(readSubject({ kind: 'material' }, ctx).values, ['Fired Clay Brick']);
  });

  it('the fixture really holds three walls with three distinct materials', async () => {
    const store = await parseMaterialStore();
    const ids = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'])], 'AND')
      .map((e) => e.expressId).sort((a, b) => a - b);
    assert.deepStrictEqual(ids, [WALL_BY_CATEGORY, WALL_BY_NAME, WALL_NO_MATCH]);
  });

  it('material=Masonry matches Wall-A through Category alone, not Wall-C\'s unrelated Category', async () => {
    const store = await parseMaterialStore();
    const out = evaluateFilterRules('m1', store, [Rule.material('eq', 'Masonry')], 'AND');
    assert.deepStrictEqual(out.map((e) => e.expressId), [WALL_BY_CATEGORY]);
  });

  it('material name matching still works — the widening is additive', async () => {
    const store = await parseMaterialStore();
    const out = evaluateFilterRules('m1', store, [Rule.material('contains', 'Steel')], 'AND');
    assert.deepStrictEqual(out.map((e) => e.expressId), [WALL_BY_NAME]);
  });

  it('zero-match is a real restrictive answer, not "no filter applied" (#4659)', async () => {
    const store = await parseMaterialStore();
    const noFilter = evaluateFilterRules('m1', store, [Rule.ifcType(['IfcWall'])], 'AND');
    assert.strictEqual(noFilter.length, 3);
    const zeroMatch = evaluateFilterRules(
      'm1', store, [Rule.ifcType(['IfcWall']), Rule.material('eq', 'Concrete')], 'AND',
    );
    assert.deepStrictEqual(zeroMatch, []);
  });
});
