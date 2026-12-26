/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Filter parity without vs with an untouched `MutablePropertyView` (#15341).
 *
 * Selecting an element in the viewer creates a `MutablePropertyView` wired the
 * same way `configureMutationView` does (`extractPropertiesOnDemand(store, id,
 * current, occurrenceId)`), where `readPropertySets` follows `HasPropertySets`
 * on `IfcTypeObject` rows while the view-less path does not.
 *
 * Option 2 semantics:
 * - A property rule without a class rule naming a type class returns NO type
 *   objects, both with and without an untouched view, for present AND missing
 *   property rules alike.
 * - A rule set that explicitly names a type class (`IfcWallType`, `IfcDoorType`)
 *   evaluates the type object's own `HasPropertySets` and returns the SAME
 *   result with and without a view.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { evaluateFilterRules, evaluateFilterRulesFederated } from './filter-evaluate.js';
import { evaluateFilterGroups } from './filter-evaluate-groups.js';
import { Rule, type Combinator, type FilterRule } from './filter-rules.js';
import type { FilterGroup } from './filter-groups.js';
import type { CustomGroupingDefinition } from './filter-custom-grouping.js';

const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('type-objects.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,#30);
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#100=IFCWALL('0Wall0000000000000001A',$,'Wall-A',$,$,$,$,$,.SOLIDWALL.);
#110=IFCWALL('0Wall0000000000000001B',$,'Wall-B',$,$,$,$,$,.SOLIDWALL.);
#120=IFCDOOR('0Door0000000000000001C',$,'Door-C',$,$,$,$,$,$);
#200=IFCWALLTYPE('0WType000000000000001A',$,'WT-Std',$,$,(#210),$,$,$,.STANDARD.);
#205=IFCDOORTYPE('0DType000000000000001A',$,'DT-Plain',$,$,(#215),$,$,$,.DOOR.,.NOTDEFINED.);
#208=IFCWALLTYPE('0WType000000000000002A',$,'WT-Unused',$,$,(#210),$,$,$,.STANDARD.);
#210=IFCPROPERTYSET('0Pset0000000000000001A',$,'Pset_WallCommon',$,(#211,#212,#213,#214,#217));
#211=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#212=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('TYPE-REF'),$);
#213=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.25),$);
#214=IFCPROPERTYSINGLEVALUE('NominalHeight',$,IFCLENGTHMEASURE(2500.),$);
#217=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);
#215=IFCPROPERTYSET('0Pset0000000000000001B',$,'Pset_DoorCommon',$,(#216));
#216=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#230=IFCRELDEFINESBYTYPE('0Rdbt0000000000000001A',$,$,$,(#100,#110),#200);
#235=IFCRELDEFINESBYTYPE('0Rdbt0000000000000001B',$,$,$,(#120),#205);
#250=IFCPROPERTYSET('0Pset0000000000000002A',$,'Pset_WallCommon',$,(#251));
#251=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('INSTANCE-REF'),$);
#260=IFCRELDEFINESBYPROPERTIES('0Rdbp0000000000000001A',$,$,$,(#100),#250);
ENDSEC;
END-ISO-10303-21;
`;

const TYPE_IDS = new Set([200, 205, 208]);

async function buildStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(FIXTURE);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as Promise<IfcDataStore>;
}

function untouchedViewerView(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties ?? null, 'm1');
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  return view;
}

/** View after an unrelated edit on both an occurrence (#100) and a type object (#200). */
function viewAfterUnrelatedEdit(store: IfcDataStore): MutablePropertyView {
  const view = untouchedViewerView(store);
  view.setProperty(100, 'Pset_Unrelated', 'Note', 'edited-wall', PropertyValueType.Label);
  view.setProperty(200, 'Pset_Unrelated', 'Note', 'edited-type', PropertyValueType.Label);
  return view;
}

function idsFor(
  store: IfcDataStore,
  rules: readonly FilterRule[],
  combinator: Combinator,
  view?: MutablePropertyView,
  customGroupings?: readonly CustomGroupingDefinition[],
): number[] {
  return evaluateFilterRules('m1', store, rules, combinator, {
    ...(view ? { mutationView: view } : {}),
    ...(customGroupings ? { customGroupings } : {}),
  })
    .map((r) => r.expressId)
    .sort((a, b) => a - b);
}

function assertAllThreeStates(
  store: IfcDataStore,
  rules: readonly FilterRule[],
  combinator: Combinator,
  expected: number[] | ((ids: number[]) => void),
  customGroupings?: readonly CustomGroupingDefinition[],
): void {
  const withoutView = idsFor(store, rules, combinator, undefined, customGroupings);
  const withUntouched = idsFor(store, rules, combinator, untouchedViewerView(store), customGroupings);
  const withUnrelatedEdit = idsFor(store, rules, combinator, viewAfterUnrelatedEdit(store), customGroupings);
  assert.deepStrictEqual(withUntouched, withoutView, 'untouched view must match no-view');
  assert.deepStrictEqual(withUnrelatedEdit, withoutView, 'unrelated edit must match no-view');
  if (typeof expected === 'function') expected(withoutView);
  else assert.deepStrictEqual(withoutView, expected);
}

describe('evaluateFilterRules — type object parity with and without mutation view (#15341)', () => {
  it('property rule without class rule (present property, plain and subject/SI) returns no type objects across all three states', async () => {
    const store = await buildStore();

    for (const rule of [
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
      Rule.property('Pset_WallCommon', 'IsExternal', 'eq', 'true'),
      { ...Rule.property('Pset_WallCommon', 'ThermalTransmittance', 'gt', '0.1'), valueUnit: 'si' as const },
    ]) {
      assertAllThreeStates(store, [rule], 'AND', [100, 110]);
    }
  });

  it('property rule without class rule (missing property) returns no type objects across all three states', async () => {
    const store = await buildStore();

    assertAllThreeStates(store, [Rule.property('Pset_WallCommon', 'IsExternal', 'isNotSet', '')], 'AND', (ids) => {
      assert.ok(ids.includes(120), 'Door-C lacks Pset_WallCommon.IsExternal and must still match');
      assert.deepStrictEqual(ids.filter((id) => TYPE_IDS.has(id)), [], 'type objects must not match a class-less missing-property rule');
    });

    assertAllThreeStates(store, [Rule.property('Pset_WallCommon', 'Reference', 'ne', 'TYPE-REF')], 'AND', (ids) => {
      assert.ok(ids.includes(100), 'Wall-A overrides Reference to INSTANCE-REF and must match ne TYPE-REF');
      assert.deepStrictEqual(ids.filter((id) => TYPE_IDS.has(id)), [], 'type objects must not match a class-less ne property rule');
    });
  });

  it('rule set naming a type class evaluates the type object own sets identically across all three states', async () => {
    const store = await buildStore();

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
    ], 'AND', [200, 208]);

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isNotSet', ''),
    ], 'AND', []);

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType', 'IfcDoorType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isNotSet', ''),
    ], 'AND', [205]);

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      { ...Rule.property('Pset_WallCommon', 'ThermalTransmittance', 'gt', '0.1'), valueUnit: 'si' as const },
    ], 'AND', [200, 208]);

    // Project LENGTHUNIT is mm; NominalHeight = 2500 mm = 2.5 m (between 2 and 3 m in SI).
    // Verifies dataType survives overlay reads on type objects after an unrelated edit.
    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'gt', '2'), valueUnit: 'si' as const },
      { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'lt', '3'), valueUnit: 'si' as const },
    ], 'AND', [200, 208]);

    // Live edit on the type object's queried property still takes effect when its type class is named.
    const edited = untouchedViewerView(store);
    edited.setProperty(200, 'Pset_WallCommon', 'ThermalTransmittance', 0.05, PropertyValueType.Real);
    assert.deepStrictEqual(idsFor(store, [
      Rule.ifcType(['IfcWallType']),
      { ...Rule.property('Pset_WallCommon', 'ThermalTransmittance', 'gt', '0.1'), valueUnit: 'si' as const },
    ], 'AND', edited), [208]);

    // Deleting a type's property set stays deleted even if the pset's GlobalId is edited (expressId identity preserved).
    const deletedSet = untouchedViewerView(store);
    deletedSet.deletePropertySet(200, 'Pset_WallCommon', { globalId: '0Pset0000000000000001A' });
    deletedSet.setAttribute(210, 'GlobalId', '0Pset0000000000000009Z');
    assert.deepStrictEqual(idsFor(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
    ], 'AND', deletedSet), [208]);
  });

  it('notIn class rule and OR property rules keep type objects out, while OR with explicit type class includes them identically', async () => {
    const store = await buildStore();

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcSlab'], 'notIn'),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
    ], 'AND', [100, 110]);

    assertAllThreeStates(store, [
      Rule.property('Pset_WallCommon', 'IsExternal', 'eq', 'true'),
      Rule.property('Pset_DoorCommon', 'IsExternal', 'eq', 'false'),
    ], 'OR', [100, 110, 120]);

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
    ], 'OR', [100, 110, 200, 208]);

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_DoorCommon', 'IsExternal', 'isSet', ''),
    ], 'OR', [120, 200, 208]);
  });

  it('federated and group evaluators match sync parity across all three states', async () => {
    const store = await buildStore();
    const untouched = untouchedViewerView(store);
    const edited = viewAfterUnrelatedEdit(store);
    const rules = [Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')];

    const fedWithout = (await evaluateFilterRulesFederated([{ id: 'm1', store }], rules, 'AND')).map((r) => r.expressId).sort((a, b) => a - b);
    const fedUntouched = (await evaluateFilterRulesFederated([{ id: 'm1', store, mutationView: untouched }], rules, 'AND')).map((r) => r.expressId).sort((a, b) => a - b);
    const fedEdited = (await evaluateFilterRulesFederated([{ id: 'm1', store, mutationView: edited }], rules, 'AND')).map((r) => r.expressId).sort((a, b) => a - b);
    assert.deepStrictEqual(fedWithout, [100, 110]);
    assert.deepStrictEqual(fedUntouched, fedWithout);
    assert.deepStrictEqual(fedEdited, fedWithout);

    const grpWithout = evaluateFilterGroups('m1', store, [{ combinator: 'AND', rules }]).map((r) => r.expressId).sort((a, b) => a - b);
    const grpUntouched = evaluateFilterGroups('m1', store, [{ combinator: 'AND', rules }], { mutationView: untouched }).map((r) => r.expressId).sort((a, b) => a - b);
    const grpEdited = evaluateFilterGroups('m1', store, [{ combinator: 'AND', rules }], { mutationView: edited }).map((r) => r.expressId).sort((a, b) => a - b);
    assert.deepStrictEqual(grpWithout, [100, 110]);
    assert.deepStrictEqual(grpUntouched, grpWithout);
    assert.deepStrictEqual(grpEdited, grpWithout);
  });

  it('customGrouping members decide type-object eligibility independently (matching lens legends) for in and notIn across all three states', async () => {
    const store = await buildStore();
    const groupings: CustomGroupingDefinition[] = [
      {
        id: 'fire',
        name: 'Fire',
        members: [{
          name: 'Rated',
          enabled: true,
          filter: [{
            combinator: 'OR',
            rules: [
              Rule.property('Pset_WallCommon', 'FireRating', 'eq', 'EI30'),
              Rule.property('Pset_WallCommon', 'FireRating', 'eq', 'EI60'),
            ],
          }],
        }],
      },
      {
        id: 'types',
        name: 'Types',
        members: [{
          name: 'ExternalWallTypes',
          enabled: true,
          filter: [{
            combinator: 'AND',
            rules: [
              Rule.ifcType(['IfcWallType']),
              Rule.property('Pset_WallCommon', 'IsExternal', 'eq', 'true'),
            ],
          }],
        }],
      },
    ];

    // Property-only member "Rated" excludes type objects even under an outer IfcWallType rule,
    // so customGrouping agrees with the standalone lens legend for both `in` and `notIn`.
    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.customGrouping({ id: 'fire', name: 'Fire' }, 'in', ['Rated']),
    ], 'AND', [], groupings);
    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.customGrouping({ id: 'fire', name: 'Fire' }, 'notIn', ['Rated']),
    ], 'AND', [200, 208], groupings);
    assertAllThreeStates(store, [
      Rule.customGrouping({ id: 'fire', name: 'Fire' }, 'in', ['Rated']),
    ], 'AND', [100, 110], groupings);

    // A member that names a type class in its own AND rules matches those type objects identically across all three states.
    assertAllThreeStates(store, [
      Rule.customGrouping({ id: 'types', name: 'Types' }, 'in', ['ExternalWallTypes']),
    ], 'AND', [200, 208], groupings);
    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType', 'IfcDoorType']),
      Rule.customGrouping({ id: 'types', name: 'Types' }, 'notIn', ['ExternalWallTypes']),
    ], 'AND', [205], groupings);
  });

  it('shared rules array across AND and OR nested groups never leaks type-object permission in either order (#15341)', async () => {
    const store = await buildStore();
    const shared: FilterRule[] = [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isNotSet', ''),
    ];
    const cases: Array<[string, FilterGroup[]]> = [
      ['AND then OR (shared)', [{ combinator: 'AND', rules: shared }, { combinator: 'OR', rules: shared }]],
      ['OR then AND (shared)', [{ combinator: 'OR', rules: shared }, { combinator: 'AND', rules: shared }]],
      ['AND then OR (copied)', [{ combinator: 'AND', rules: [...shared] }, { combinator: 'OR', rules: [...shared] }]],
      ['OR then AND (copied)', [{ combinator: 'OR', rules: [...shared] }, { combinator: 'AND', rules: [...shared] }]],
    ];
    for (const [label, filter] of cases) {
      const groupings: CustomGroupingDefinition[] = [{
        id: 'shared-arr',
        name: 'SharedArr',
        members: [{ name: 'M', enabled: true, filter }],
      }];
      const rule = Rule.customGrouping({ id: 'shared-arr', name: 'SharedArr' }, 'in', ['M']);
      for (const view of [undefined, untouchedViewerView(store), viewAfterUnrelatedEdit(store)]) {
        const matched = idsFor(store, [rule], 'AND', view, groupings);
        assert.ok(!matched.includes(205), `${label}: DoorType #205 must not match OR branch via cached AND permission`);
        assert.ok(matched.includes(200) && matched.includes(208), `${label}: WallTypes still match via IfcWallType in OR branch`);
        assert.ok(matched.includes(120), `${label}: Door-C still matches isNotSet in OR branch`);
      }
    }
  });

  it('malformed HasPropertySets typed payloads like IFCINTEGER(210) are rejected identically across all three states (#15341)', async () => {
    const malformed = FIXTURE
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,IFCINTEGER(210),$,$,$,.STANDARD.);')
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(IFCINTEGER(210)),$,$,$,.STANDARD.);');
    const bytes = new TextEncoder().encode(malformed);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;

    assertAllThreeStates(store, [
      Rule.ifcType(['IfcWallType']),
      Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
    ], 'AND', []);

    // Quoted source strings like ('#210') in HasPropertySets are not STEP references across all three states,
    // while an explicit positional edit token ['#210'] on slot 5 still resolves.
    const quotedProp = FIXTURE
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(\'#210\'),$,$,$,.STANDARD.);')
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,$,$,$,$,.STANDARD.);');
    const quotedPropStore = await new IfcParser().parseColumnar(new TextEncoder().encode(quotedProp).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    const propRules: FilterRule[] = [Rule.ifcType(['IfcWallType']), Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')];
    assertAllThreeStates(quotedPropStore, propRules, 'AND', []);
    const viewWithPropSlot5Token = untouchedViewerView(quotedPropStore);
    viewWithPropSlot5Token.setPositionalAttribute(200, 5, ['#210']);
    assert.deepStrictEqual(idsFor(quotedPropStore, propRules, 'AND', viewWithPropSlot5Token), [200]);
  });

  it('scopedTypeClasses and repeated subject rules parse each type object pset once per entity (#15341)', async () => {
    const store = await buildStore();
    const origGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    let pset210Lookups = 0;
    store.entityIndex.byId.get = (id: number) => {
      if (id === 210) pset210Lookups++;
      return origGet(id);
    };

    const countFor = (fn: () => void): number => {
      pset210Lookups = 0;
      fn();
      return pset210Lookups;
    };

    try {
      // 4 OR misses on one type object with scopedTypeClasses -> same lookup count as 1 rule (not 4x).
      const oneOrLookup = countFor(() => {
        const res = evaluateFilterRules('m1', store, [
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-1'),
        ], 'OR', { candidateExpressIds: [200], scopedTypeClasses: ['IfcWallType'] });
        assert.deepStrictEqual(res, []);
      });
      const fourOrLookups = countFor(() => {
        const res = evaluateFilterRules('m1', store, [
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-1'),
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-2'),
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-3'),
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-4'),
        ], 'OR', { candidateExpressIds: [200], scopedTypeClasses: ['IfcWallType'] });
        assert.deepStrictEqual(res, []);
      });
      assert.ok(oneOrLookup > 0, 'baseline lookup must actually extract #210');
      assert.equal(fourOrLookups, oneOrLookup, '4 OR property misses must reuse per-entity pset cache');

      // 3 repeated SI subject rules on #200 -> same lookup count as 1 SI rule (not 3x).
      const oneSiLookup = countFor(() => {
        const res = evaluateFilterRules('m1', store, [
          Rule.ifcType(['IfcWallType']),
          { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'gt', '1'), valueUnit: 'si' as const },
        ], 'AND', { candidateExpressIds: [200] });
        assert.deepStrictEqual(res.map((r) => r.expressId), [200]);
      });
      const threeSiLookups = countFor(() => {
        const res = evaluateFilterRules('m1', store, [
          Rule.ifcType(['IfcWallType']),
          { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'gt', '1'), valueUnit: 'si' as const },
          { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'gt', '2'), valueUnit: 'si' as const },
          { ...Rule.property('Pset_WallCommon', 'NominalHeight', 'lt', '3'), valueUnit: 'si' as const },
        ], 'AND', { candidateExpressIds: [200] });
        assert.deepStrictEqual(res.map((r) => r.expressId), [200]);
      });
      assert.equal(threeSiLookups, oneSiLookup, '3 repeated subject rules must reuse per-entity pset cache');
    } finally {
      store.entityIndex.byId.get = origGet;
    }
  });

  it('quantity rules exclude type objects without a class rule and match type HasPropertySets identically across all three states (#15341)', async () => {
    const withTypeQto = FIXTURE
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);')
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#220),$,$,$,.STANDARD.);')
      .replace('ENDSEC;\nEND-ISO-10303-21;',
        '#220=IFCELEMENTQUANTITY(\'0Qset0000000000000001A\',$,\'Qto_WallTypeOwn\',$,$,(#221));\n'
        + '#221=IFCQUANTITYVOLUME(\'NetVolume\',$,$,12.5,$);\n'
        + '#270=IFCELEMENTQUANTITY(\'0Qset0000000000000002A\',$,\'Qto_WallTypeOwn\',$,$,(#271));\n'
        + '#271=IFCQUANTITYVOLUME(\'NetVolume\',$,$,4.0,$);\n'
        + '#272=IFCRELDEFINESBYPROPERTIES(\'0Rdbq0000000000000001A\',$,$,$,(#100),#270);\n'
        + 'ENDSEC;\nEND-ISO-10303-21;');
    const bytes = new TextEncoder().encode(withTypeQto);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    const viewerViewWithTypeQtos = () => {
      const view = untouchedViewerView(store);
      view.setQuantityExtractor((id, current = view) => {
        if (TYPE_IDS.has(id)) return extractTypeEntityOwnQuantities(store, id, current);
        return extractQuantitiesOnDemand(store, id, current);
      });
      return view;
    };
    const editedView = () => {
      const view = viewerViewWithTypeQtos();
      view.setProperty(100, 'Pset_Unrelated', 'Note', 'edited-wall', PropertyValueType.Label);
      view.setProperty(200, 'Pset_Unrelated', 'Note', 'edited-type', PropertyValueType.Label);
      return view;
    };

    const untypedQty: FilterRule[] = [Rule.quantity('Qto_WallTypeOwn', 'NetVolume', 'gt', 1)];
    const untypedSiQty: FilterRule[] = [{ ...Rule.quantity('Qto_WallTypeOwn', 'NetVolume', 'gt', 0), valueUnit: 'si' }];
    const typedQty: FilterRule[] = [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_WallTypeOwn', 'NetVolume', 'gt', 10)];
    const typedSiQty: FilterRule[] = [Rule.ifcType(['IfcWallType']), { ...Rule.quantity('Qto_WallTypeOwn', 'NetVolume', 'gt', 0), valueUnit: 'si' }];

    for (const [rules, expected] of [
      [untypedQty, [100]],
      [untypedSiQty, [100]],
      [typedQty, [200, 208]],
      [typedSiQty, [200, 208]],
    ] as Array<[FilterRule[], number[]]>) {
      const noView = idsFor(store, rules, 'AND', undefined);
      const untouched = idsFor(store, rules, 'AND', viewerViewWithTypeQtos());
      const edited = idsFor(store, rules, 'AND', editedView());
      assert.deepStrictEqual(noView, expected);
      assert.deepStrictEqual(untouched, expected);
      assert.deepStrictEqual(edited, expected);
    }

    // Live quantity edit on a type object (#200) is reflected when the type class is named.
    const viewWithTypeQtyEdit = viewerViewWithTypeQtos();
    viewWithTypeQtyEdit.setQuantity(200, 'Qto_WallTypeOwn', 'NetVolume', 2.0, QuantityType.Volume);
    assert.deepStrictEqual(idsFor(store, typedQty, 'AND', viewWithTypeQtyEdit), [208]);

    // Deleting quantity entity #221 removes NetVolume from both types instead of falling back to the unedited file.
    const viewWithDeletedQty = viewerViewWithTypeQtos();
    viewWithDeletedQty.deleteEntity(221);
    assert.deepStrictEqual(idsFor(store, typedQty, 'AND', viewWithDeletedQty), []);

    // An unrelated broken ref in HasPropertySets must not erase a live positional edit on #221.
    const withBrokenSibling = withTypeQto.replace(
      '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);',
      '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220,#99999),$,$,$,.STANDARD.);',
    );
    const brokenStore = await new IfcParser().parseColumnar(new TextEncoder().encode(withBrokenSibling).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    const viewWithPosEdit = untouchedViewerView(brokenStore);
    viewWithPosEdit.setPositionalAttribute(221, 3, 25.0);
    assert.deepStrictEqual(
      idsFor(brokenStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_WallTypeOwn', 'NetVolume', 'gt', 20)], 'AND', viewWithPosEdit),
      [200, 208],
    );

    // Malformed HasPropertySets quantity payloads like IFCINTEGER(220), (IFCINTEGER(220)), and quoted ('#220') are rejected identically across all three states.
    const malformedQto = withTypeQto
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,IFCINTEGER(220),$,$,$,.STANDARD.);')
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(IFCINTEGER(220)),$,$,$,.STANDARD.);');
    const malformedQtoStore = await new IfcParser().parseColumnar(new TextEncoder().encode(malformedQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    assertAllThreeStates(malformedQtoStore, typedQty, 'AND', []);

    const quotedRefQto = withTypeQto
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(\'#220\'),$,$,$,.STANDARD.);')
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,$,$,$,$,.STANDARD.);');
    const quotedRefStore = await new IfcParser().parseColumnar(new TextEncoder().encode(quotedRefQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    assertAllThreeStates(quotedRefStore, typedQty, 'AND', []);
    // An explicit positional edit token on slot 5 still resolves '#220'.
    const viewWithSlot5Token = untouchedViewerView(quotedRefStore);
    viewWithSlot5Token.setPositionalAttribute(200, 5, ['#220']);
    assert.deepStrictEqual(idsFor(quotedRefStore, typedQty, 'AND', viewWithSlot5Token), [200]);

    // 256 IfcPropertySets + 1 IfcElementQuantity in HasPropertySets matches identically across all three states (non-quantities don't exhaust quantity budget).
    const extraPsets = Array.from({ length: 256 }, (_, i) => `#${1000 + i}=IFCPROPERTYSET('0ExtraPset00000000${String(i).padStart(4, '0')}',$,'Pset_Extra_${i}',$,(#211));`).join('\n');
    const manyPsetRefs = Array.from({ length: 256 }, (_, i) => `#${1000 + i}`).join(',');
    const manyPsetsPlusOneQto = withTypeQto
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        `#200=IFCWALLTYPE('0WType000000000000001A',$,'WT-Std',$,$,(${manyPsetRefs},#220),$,$,$,.STANDARD.);`)
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,$,$,$,$,.STANDARD.);')
      .replace('ENDSEC;\nEND-ISO-10303-21;', `${extraPsets}\nENDSEC;\nEND-ISO-10303-21;`);
    const manyPsetsStore = await new IfcParser().parseColumnar(new TextEncoder().encode(manyPsetsPlusOneQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    assertAllThreeStates(manyPsetsStore, typedQty, 'AND', [200]);

    // Budget exhaustion (>256 live IfcElementQuantity definitions) refuses visibly with OccurrenceQuantityReadError (matching occurrences) instead of silently dropping or reverting to the unedited file.
    const extraQtos = Array.from({ length: 257 }, (_, i) => `#${2000 + i}=IFCELEMENTQUANTITY('0ExtraQto000000000${String(i).padStart(4, '0')}',$,'Qto_Extra_${i}',$,$,(#221));`).join('\n');
    const manyQtoRefs = Array.from({ length: 257 }, (_, i) => `#${2000 + i}`).join(',');
    const overBudgetQto = withTypeQto
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        `#200=IFCWALLTYPE('0WType000000000000001A',$,'WT-Std',$,$,(${manyQtoRefs}),$,$,$,.STANDARD.);`)
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#220),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,$,$,$,$,.STANDARD.);')
      .replace('ENDSEC;\nEND-ISO-10303-21;', `${extraQtos}\nENDSEC;\nEND-ISO-10303-21;`);
    const overBudgetStore = await new IfcParser().parseColumnar(new TextEncoder().encode(overBudgetQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    const overBudgetEditedView = viewAfterUnrelatedEdit(overBudgetStore);
    assert.throws(
      () => idsFor(overBudgetStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_Extra_0', 'NetVolume', 'gt', 10)], 'AND', overBudgetEditedView),
      /Native occurrence quantity sets exceed the read limit/,
    );

    // Source-backed store without onDemandQuantityMap still resolves IfcRelDefinesByProperties type quantities after an unrelated edit.
    const relTypeQto = FIXTURE.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      '#280=IFCELEMENTQUANTITY(\'0Qset0000000000000003A\',$,\'Qto_RelType\',$,$,(#281));\n'
      + '#281=IFCQUANTITYVOLUME(\'NetVolume\',$,$,15.0,$);\n'
      + '#282=IFCRELDEFINESBYPROPERTIES(\'0Rdbq0000000000000002A\',$,$,$,(#200),#280);\n'
      + 'ENDSEC;\nEND-ISO-10303-21;',
    );
    const relTypeStore = await new IfcParser().parseColumnar(new TextEncoder().encode(relTypeQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    relTypeStore.onDemandQuantityMap = undefined;
    assertAllThreeStates(relTypeStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_RelType', 'NetVolume', 'gt', 10)], 'AND', [200]);

    // Duplicate IfcRelDefinesByProperties quantity sets sharing the same name and GlobalId drop the second set identically across all three states.
    const dupRelTypeQto = FIXTURE
      .replace('#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,(#210),$,$,$,.STANDARD.);',
        '#200=IFCWALLTYPE(\'0WType000000000000001A\',$,\'WT-Std\',$,$,$,$,$,$,.STANDARD.);')
      .replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        '#290=IFCELEMENTQUANTITY(\'0DupQset0000000000001A\',$,\'Qto_DupRel\',$,$,(#291));\n'
        + '#291=IFCQUANTITYLENGTH(\'Len\',$,$,3.0,$);\n'
        + '#292=IFCRELDEFINESBYPROPERTIES(\'0RdbqDup0000000000001A\',$,$,$,(#200),#290);\n'
        + '#293=IFCELEMENTQUANTITY(\'0DupQset0000000000001A\',$,\'Qto_DupRel\',$,$,(#294));\n'
        + '#294=IFCQUANTITYAREA(\'Ar\',$,$,4.0,$);\n'
        + '#295=IFCRELDEFINESBYPROPERTIES(\'0RdbqDup0000000000002A\',$,$,$,(#200),#293);\n'
        + 'ENDSEC;\nEND-ISO-10303-21;',
      );
    const dupRelStore = await new IfcParser().parseColumnar(new TextEncoder().encode(dupRelTypeQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    assertAllThreeStates(dupRelStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_DupRel', 'Ar', 'gt', 1)], 'AND', []);
    assertAllThreeStates(dupRelStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('Qto_DupRel', 'Len', 'gt', 1)], 'AND', [200]);

    // Unnamed related quantity sets with neither Name nor GlobalId are retained as distinct sets across all three states.
    const unnamedRelTypeQto = dupRelTypeQto
      .replace('#290=IFCELEMENTQUANTITY(\'0DupQset0000000000001A\',$,\'Qto_DupRel\',$,$,(#291));',
        '#290=IFCELEMENTQUANTITY($,$,$,$,$,(#291));')
      .replace('#293=IFCELEMENTQUANTITY(\'0DupQset0000000000001A\',$,\'Qto_DupRel\',$,$,(#294));',
        '#293=IFCELEMENTQUANTITY($,$,$,$,$,(#294));');
    const unnamedRelStore = await new IfcParser().parseColumnar(new TextEncoder().encode(unnamedRelTypeQto).buffer as ArrayBuffer, { disableWorkerScan: true }) as unknown as IfcDataStore;
    assertAllThreeStates(unnamedRelStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('', 'Ar', 'gt', 1)], 'AND', [200]);
    assertAllThreeStates(unnamedRelStore, [Rule.ifcType(['IfcWallType']), Rule.quantity('', 'Len', 'gt', 1)], 'AND', [200]);
  });
});
