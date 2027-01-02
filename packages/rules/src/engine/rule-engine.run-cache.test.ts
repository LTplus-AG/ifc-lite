/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run-scoped caching in `runRuleSet`:
 *  1. Regression tests (work counters through observable store seams — no
 *     wall-clock thresholds; fail on `main`, pass with the run cache).
 *  2. Equivalence tests comparing multi-rule runs against an independent
 *     one-rule-at-a-time reference across all requirement kinds, subject
 *     options, federation, duplicate IDs, damaged inputs, host overrides,
 *     live `mutationView` overlays, concurrent runs, mid-scan errors, and
 *     `onProgress` / `AbortSignal`.
 */

import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { IfcParser, asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { runRuleSet } from './rule-engine.js';
import type { InformationRule, RuleSetFile } from '../rule-set/rule-set.js';
import { Rule, type FilterRule } from '../filter/filter-rules.js';
import type { EvaluatorModel } from '../filter/filter-evaluate.js';

const RICH_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('rich','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31,#32));
#31= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#32= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#100= IFCBUILDINGSTOREY('0Storey0000000000000100',$,'Level 1',$,$,#40,$,$,.ELEMENT.,0.);
#200= IFCWALLTYPE('0Type000000000000000200',$,'WT-A',$,$,(#210,#220),$,$,$,.STANDARD.);
#211= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);
#212= IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#210= IFCPROPERTYSET('0TPset0000000000000210',$,'Pset_WallCommon',$,(#211,#212));
#221= IFCQUANTITYLENGTH('NominalThickness',$,$,250.,$);
#220= IFCELEMENTQUANTITY('0TQto00000000000000220',$,'Qto_WallBaseQuantities',$,'BaseQuantities',(#221));
#250= IFCELEMENTASSEMBLY('0Asm000000000000000250',$,'Core Assembly',$,$,#40,$,$,.NOTDEFINED.,.USERDEFINED.);
#251= IFCPROPERTYSINGLEVALUE('AssemblyCode',$,IFCLABEL('ASM-9'),$);
#252= IFCPROPERTYSET('0APset0000000000000252',$,'Pset_Assembly',$,(#251));
#253= IFCRELDEFINESBYPROPERTIES('0ARel00000000000000253',$,$,$,(#250),#252);
#300= IFCMATERIAL('Concrete',$,'Structural');
#301= IFCMATERIAL('Brick',$,'Masonry');
#310= IFCCLASSIFICATION('Uniclass',$,$,'Uniclass 2015',$,$,$);
#311= IFCCLASSIFICATIONREFERENCE($,'EF_25_10','Walls',#310,$);
#312= IFCCLASSIFICATIONREFERENCE($,'EF_30_20','Roofs',#310,$);
#401= IFCWALL('0Wall100000000000000001',$,'Wall 1','Exterior','WallType1',#40,$,'W1',.STANDARD.);
#402= IFCWALL('0Wall200000000000000002',$,'Wall 2','Interior','WallType1',#40,$,'W2',.POLYGONAL.);
#403= IFCWALL('0Wall300000000000000003',$,'Wall 3',$,$,#40,$,'W3',.NOTDEFINED.);
#404= IFCDOORSTANDARDCASE('0Door100000000000000004',$,'Door 1',$,$,#40,$,'D1',2100.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);
#405= IFCDOOR('0Door200000000000000005',$,'Door 2',$,$,#40,$,'D2',2100.,900.,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#406= IFCSLAB('0Slab100000000000000006',$,'Slab 1',$,$,#40,$,'S1',.FLOOR.);
#410= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);
#411= IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('50dB'),$);
#412= IFCPROPERTYSINGLEVALUE('StartDate',$,IFCLABEL('2026-01-01'),$);
#413= IFCPROPERTYSINGLEVALUE('EndDate',$,IFCLABEL('2026-06-01'),$);
#414= IFCPROPERTYSET('0WPset0000000000000414',$,'Pset_WallCommon',$,(#410,#411,#412,#413));
#415= IFCRELDEFINESBYPROPERTIES('0WRel00000000000000415',$,$,$,(#401),#414);
#420= IFCQUANTITYLENGTH('Width',$,$,300.,$);
#421= IFCQUANTITYAREA('NetSideArea',$,$,12.5,$);
#422= IFCELEMENTQUANTITY('0WQto00000000000000422',$,'Qto_WallBaseQuantities',$,'BaseQuantities',(#420,#421));
#423= IFCRELDEFINESBYPROPERTIES('0WQRel0000000000000423',$,$,$,(#401,#402),#422);
#430= IFCRELDEFINESBYTYPE('0TRel00000000000000430',$,$,$,(#401,#402,#403),#200);
#431= IFCRELASSOCIATESMATERIAL('0MRel10000000000000431',$,$,$,(#401,#402),#300);
#432= IFCRELASSOCIATESMATERIAL('0MRel20000000000000432',$,$,$,(#402),#301);
#433= IFCRELASSOCIATESCLASSIFICATION('0CRel10000000000000433',$,$,$,(#401,#402),#311);
#434= IFCRELASSOCIATESCLASSIFICATION('0CRel20000000000000434',$,$,$,(#406),#312);
#435= IFCRELAGGREGATES('0Agg000000000000000435',$,$,$,#250,(#401,#403));
#436= IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont00000000000000436',$,$,$,(#401,#402,#403,#404,#405,#406),#100);
ENDSEC;
END-ISO-10303-21;
`;

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function appBlock(rules: FilterRule[], combinator: 'AND' | 'OR' = 'AND') {
  return { groups: [{ rules, combinator }], authoredAs: 'chips' as const };
}

/** Repeat trailing filler rules so a test crosses the `> 10` run-cache threshold. */
function withCacheActive(rules: InformationRule[], minCount = 12): InformationRule[] {
  const out = [...rules];
  while (out.length < minCount) {
    out.push({
      id: `pad-${out.length}`,
      name: `Pad ${out.length}`,
      applicability: appBlock([Rule.ifcType(['IfcSlab'])]),
      requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) },
    });
  }
  return out;
}

/** Independent slow reference: run each rule in its own isolated `runRuleSet`
 *  call with a single-rule `RuleSetFile` (no cross-rule cache possible). */
async function runIndividuallyReference(
  ruleSet: RuleSetFile,
  models: ReadonlyArray<EvaluatorModel>,
  definedModelTagIds?: ReadonlySet<string>,
) {
  const specs = [];
  let modelInfo;
  for (const rule of ruleSet.rules) {
    const single = await runRuleSet({
      ruleSet: { ...ruleSet, rules: [rule] },
      models,
      definedModelTagIds,
    });
    specs.push(single.specificationResults[0]);
    modelInfo = single.modelInfo;
  }
  return { specs, modelInfo };
}

describe('runRuleSet run-scoped cache — regression work counters', () => {
  it('reuses applicability scans and on-demand entity reads across repeated rules', async () => {
    const store = await parseStep(RICH_IFC);

    // Observable seams on the real parsed store:
    //  - entities.getTypeName counts applicability scans over wall rows
    //  - entityIndex.byId.get counts STEP entity extractions (properties,
    //    quantities, attributes, materials, classifications)
    let typeNameReads = 0;
    const origGetTypeName = store.entities.getTypeName.bind(store.entities);
    store.entities.getTypeName = (id: number) => {
      typeNameReads++;
      return origGetTypeName(id);
    };

    let byIdGets = 0;
    const origByIdGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    store.entityIndex.byId.get = (id: number) => {
      byIdGets++;
      return origByIdGet(id);
    };

    const rules: InformationRule[] = [];
    for (let i = 0; i < 20; i++) {
      const mod = i % 5;
      const reqRule: FilterRule = mod === 0
        ? Rule.property('Pset_WallCommon', i % 2 === 0 ? 'FireRating' : 'IsExternal', 'isSet', '')
        : mod === 1
        ? Rule.quantity('Qto_WallBaseQuantities', 'Width', 'gt', 100)
        : mod === 2
        ? Rule.attribute(i % 2 === 0 ? 'Description' : 'ObjectType', 'isSet', '')
        : mod === 3
        ? Rule.material('contains', '')
        : Rule.classification('Uniclass 2015', 'isSet', '');
      rules.push({
        id: `r-${i}`,
        name: `Wall check ${i}`,
        applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([reqRule]) },
      });
    }

    const report = await runRuleSet({ ruleSet: { version: 1, name: '20 wall rules', rules }, models: [{ id: 'm1', store }] });
    assert.equal(report.specificationResults.length, 20);
    // 1 applicability scan (3 walls) + 1 attribute extraction per wall (3) = 6
    // (main runs 20 applicability scans + 4 attribute rules × 3 walls = 72).
    assert.equal(typeNameReads, 6, `expected 1 applicability scan + 1 attribute read per wall (6 getTypeName calls), got ${typeNameReads}`);
    // On main, 20 rules × 3 walls re-parse STEP entities repeatedly (> 200 byId.get calls).
    // With the run cache, each wall's family and the shared IfcWallType are extracted once (< 70).
    assert.ok(byIdGets < 70, `expected cached entity reads (< 70 byId.get calls), got ${byIdGets}`);
  });

  it('caches type-level quantity sets and merged property sets above the small-set threshold, and stays uncached when no applicability repeats', async () => {
    const store = await parseStep(RICH_IFC);
    let typeQtyReads = 0;
    let propReads = 0;
    const fakeStore: IfcDataStore = {
      ...store,
      sourceKind: 'tabular',
      source: asSourceBytes(new Uint8Array(0)),
      properties: {
        ...store.properties,
        getForEntity: (id: number) => {
          if (id === 401) propReads++;
          return id === 401
            ? [{ name: 'Pset_WallCommon', globalId: 'g', properties: [{ name: 'FireRating', value: '2HR', type: PropertyValueType.String }] }]
            : [];
        },
      },
      quantities: {
        ...store.quantities,
        getForEntity: (id: number) => {
          if (id === 200) typeQtyReads++;
          return id === 200
            ? [{ name: 'Qto_WallBaseQuantities', globalId: 'qg', quantities: [{ name: 'NominalThickness', value: 250, type: QuantityType.Length }] }]
            : [];
        },
      },
    };
    const makePropRule = (i: number): InformationRule => ({
      id: `rp-${i}`,
      name: `prop check ${i}`,
      applicability: appBlock([Rule.ifcType(['IfcWall'])]),
      requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) },
    });
    const makeQtyRule = (i: number): InformationRule => ({
      id: `rq-${i}`,
      name: `type qty check ${i}`,
      applicability: appBlock([Rule.ifcType(['IfcWall'])]),
      requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'NominalThickness', 'eq', 250), inherit: 'type' }]) },
    });

    // Small set (<= 10 rules): runs the exact uncached path (3 walls × 1 rule = 3 typeQty reads).
    const small = await runRuleSet({ ruleSet: { version: 1, name: 'small', rules: [makeQtyRule(0)] }, models: [{ id: 'm1', store: fakeStore }] });
    assert.equal(small.specificationResults[0].passedCount, 3);
    assert.equal(typeQtyReads, 3, `expected uncached small set (3 typeQty reads), got ${typeQtyReads}`);

    // 11 rules with NO repeated applicability: stays uncached so non-overlapping sets pay no cache overhead.
    propReads = 0;
    const disjointRules: InformationRule[] = Array.from({ length: 11 }, (_, i) => ({
      id: `disj-${i}`,
      name: `disjoint ${i}`,
      applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.name('contains', i === 0 ? 'Wall 1' : `Wall ${i + 99}`)]),
      requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) },
    }));
    await runRuleSet({ ruleSet: { version: 1, name: 'disjoint 11', rules: disjointRules }, models: [{ id: 'm1', store: fakeStore }] });
    assert.equal(propReads, 1);

    // Above threshold (> 10 rules) with repeated applicability: 6 prop rules + 6 type-qty rules on 3 walls
    // -> 1 mergedPset read for #401 (main does 6) and 1 typeQty read for #200 (main does 18).
    typeQtyReads = 0;
    propReads = 0;
    const rules = [...Array.from({ length: 6 }, (_, i) => makePropRule(i)), ...Array.from({ length: 6 }, (_, i) => makeQtyRule(i))];
    const report = await runRuleSet({ ruleSet: { version: 1, name: '12 rules', rules }, models: [{ id: 'm1', store: fakeStore }] });
    assert.equal(report.specificationResults[0].passedCount, 1);
    assert.equal(report.specificationResults[11].passedCount, 3);
    assert.equal(propReads, 1, `expected 1 cached mergedPset read for #401 across 6 rules, got ${propReads}`);
    assert.equal(typeQtyReads, 1, `expected 1 cached typeQty read for #200 across 6 rules × 3 walls, got ${typeQtyReads}`);
  });

  it('keeps at most half a million properties and list entries, so a large model cannot fill the heap', async () => {
    const store = await parseStep(RICH_IFC);
    const property = { name: 'Other', value: 'x', type: PropertyValueType.String };
    const many = new Array<typeof property>(300_000).fill(property);
    const list = { ...property, values: new Array<string>(300_000).fill('x') };
    // The same amount as single properties, as one list, and as a list inside a complex property.
    for (const large of [many, [list], [{ ...property, members: [list] }]]) {
      const reads = new Map<number, number>();
      const fakeStore: IfcDataStore = {
        ...store,
        sourceKind: 'tabular',
        source: asSourceBytes(new Uint8Array(0)),
        properties: {
          ...store.properties,
          getForEntity: (id: number) => {
            reads.set(id, (reads.get(id) ?? 0) + 1);
            return [
              { name: 'Pset_WallCommon', globalId: 'g', properties: [{ name: 'FireRating', value: '2HR', type: PropertyValueType.String }] },
              ...(id !== 401 && id !== 402 ? [] : [{ name: 'Pset_Large', globalId: 'h', properties: large }]),
            ];
          },
        },
      };
      const rules: InformationRule[] = Array.from({ length: 12 }, (_, i) => ({
        id: `r-${i}`,
        name: `prop check ${i}`,
        applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) },
      }));
      const report = await runRuleSet({ ruleSet: { version: 1, name: '12 rules', rules }, models: [{ id: 'm1', store: fakeStore }] });
      assert.deepEqual(report.specificationResults.map((r) => r.passedCount), new Array(12).fill(3));
      // #401 and #402 are 300 000 each, so only the first fits; the small #403 still does.
      assert.deepEqual([401, 402, 403].map((id) => reads.get(id)), [1, 12, 1]);
    }
  });

  it('reports a rule whose applicability cannot be read and still runs the others', async () => {
    const store = await parseStep(RICH_IFC);
    const good: InformationRule[] = Array.from({ length: 11 }, (_, i) => ({
      id: `r-${i}`,
      name: `prop check ${i}`,
      applicability: appBlock([Rule.ifcType(['IfcWall'])]),
      requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) },
    }));
    const damaged = { get kind(): never { throw new Error('damaged rule'); } } as unknown as FilterRule;
    const bad: InformationRule = { ...good[0], id: 'bad', applicability: appBlock([damaged]) };
    const models: EvaluatorModel[] = [{ id: 'm1', store }];
    const ruleSet: RuleSetFile = { version: 1, name: 'one damaged', rules: [good[0], bad, ...good.slice(1)] };
    const report = await runRuleSet({ ruleSet, models });
    assert.deepEqual(report.specificationResults, (await runIndividuallyReference(ruleSet, models)).specs);
    assert.equal(report.specificationResults.length, 12);
  });
});

describe('runRuleSet run-scoped cache — equivalence & adversarial edge cases', () => {
  it('matches single-rule reference across all requirement kinds, inherit modes, exactClass and caseSensitive', async () => {
    const store = await parseStep(RICH_IFC);
    const models: EvaluatorModel[] = [{ id: 'm1', store }];
    const rules: InformationRule[] = [
      // Repeated applicability with mixed requirement kinds & options
      { id: 'r1', name: 'prop own/type', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) } },
      { id: 'r2', name: 'prop type inherit', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'IsExternal', 'eq', 'True')]) } },
      { id: 'r3', name: 'prop agg inherit', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([{ ...Rule.property('Pset_Assembly', 'AssemblyCode', 'eq', 'ASM-9'), inherit: 'aggregation' }]) } },
      { id: 'r4', name: 'qty own between', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([
          Rule.quantity('Qto_WallBaseQuantities', 'Width', 'gte', 200),
          Rule.quantity('Qto_WallBaseQuantities', 'Width', 'lte', 350),
        ]) } },
      { id: 'r5', name: 'qty type inherit', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'NominalThickness', 'eq', 250), inherit: 'type' }]) } },
      { id: 'r6', name: 'qty SI', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'Width', 'eq', 0.3), valueUnit: 'si' }]) } },
      { id: 'r7', name: 'attr + predefinedType', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.attribute('Description', 'eq', 'Exterior'), Rule.predefinedType(['STANDARD'])]) } },
      { id: 'r8', name: 'material', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.material('eq', 'Brick')]) } },
      { id: 'r9', name: 'classification', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.classification('Uniclass 2015', 'eq', 'EF_25_10')]) } },
      { id: 'r10', name: 'unique tag', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'unique', subject: { kind: 'attribute', name: 'Tag' }, scope: 'perModel' } },
      { id: 'r11', name: 'aggregate sum width', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'aggregate', fn: 'sum', subject: { kind: 'quantity', setName: 'Qto_WallBaseQuantities', quantityName: 'Width' },
          groupBy: { subject: { kind: 'material' } }, op: 'gte', value: 300 } },
      { id: 'r12', name: 'aggregate count universe', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'aggregate', fn: 'count',
          groupBy: { subject: { kind: 'parent' }, universe: appBlock([Rule.ifcType(['IfcElementAssembly'])]) }, op: 'gte', value: 1 } },
      { id: 'r13', name: 'compare dates', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'compare',
          left: { kind: 'property', setName: 'Pset_WallCommon', propertyName: 'EndDate' },
          right: { kind: 'property', setName: 'Pset_WallCommon', propertyName: 'StartDate' },
          op: 'gt', valueType: 'date' } },
      { id: 'r14', name: 'unit mm', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'unit', subject: { kind: 'quantity', setName: 'Qto_WallBaseQuantities', quantityName: 'Width' }, unit: 'mm' } },
      // exactClass + caseSensitive distinction on IfcDoorStandardCase vs IfcDoor
      { id: 'r15', name: 'door grouped', applicability: appBlock([{ kind: 'ifcType', op: 'in', values: ['IfcDoor'] }], 'OR'),
        requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      { id: 'r16', name: 'door exact', applicability: appBlock([{ kind: 'ifcType', op: 'in', values: ['IfcDoor'], exactClass: true }], 'OR'),
        requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      { id: 'r17', name: 'door exact case-insensitive', applicability: appBlock([{ kind: 'ifcType', op: 'in', values: ['ifcdoor'], exactClass: true }], 'OR'),
        caseSensitive: false, requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      { id: 'r18', name: 'door exact case-sensitive', applicability: appBlock([{ kind: 'ifcType', op: 'in', values: ['ifcdoor'], exactClass: true }], 'OR'),
        caseSensitive: true, requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      // Property-filtered applicability sharing cache with requirements
      { id: 'r19', name: 'app property filter 1',
        applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.property('Pset_WallCommon', 'FireRating', 'eq', '1HR')]),
        requirement: { kind: 'element', block: appBlock([Rule.material('eq', 'Concrete')]) } },
      { id: 'r20', name: 'app property filter 2',
        applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]),
        requirement: { kind: 'element', block: appBlock([Rule.attribute('PredefinedType', 'eq', 'POLYGONAL')]) } },
    ];
    const ruleSet: RuleSetFile = { version: 1, name: 'full matrix', rules };
    const combined = await runRuleSet({ ruleSet, models });
    const ref = await runIndividuallyReference(ruleSet, models);
    assert.deepStrictEqual(combined.specificationResults, ref.specs);
    assert.deepStrictEqual(combined.modelInfo, ref.modelInfo);
  });

  it('does not mix federated models that share identical expressIds', async () => {
    const storeA = await parseStep(RICH_IFC);
    const storeB = await parseStep(RICH_IFC.replace("'1HR'", "'4HR'").replace("'Concrete'", "'Timber'"));
    const models: EvaluatorModel[] = [
      { id: 'model-a', store: storeA },
      { id: 'model-b', store: storeB },
    ];
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'federated',
      rules: withCacheActive([
        { id: 'r1', name: 'fire 4HR', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '4HR')]) } },
        { id: 'r2', name: 'fire 1HR', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '1HR')]) } },
        { id: 'r3', name: 'material timber', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.material('eq', 'Timber')]) } },
        { id: 'r4', name: 'material concrete', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.material('eq', 'Concrete')]) } },
      ]),
    };
    const combined = await runRuleSet({ ruleSet, models });
    const ref = await runIndividuallyReference(ruleSet, models);
    assert.deepStrictEqual(combined.specificationResults, ref.specs);
    // Wall #401 in model-a is 1HR/Concrete, in model-b is 4HR/Timber
    const r1Rows = combined.specificationResults[0].entityResults;
    assert.equal(r1Rows.find((r) => r.modelId === 'model-a' && r.expressId === 401)?.passed, false);
    assert.equal(r1Rows.find((r) => r.modelId === 'model-b' && r.expressId === 401)?.passed, true);
  });

  it('keeps the old path when mutationView is present (including edits made mid-run)', async () => {
    const store = await parseStep(RICH_IFC);
    const view = new MutablePropertyView(store.properties ?? null, 'm1');
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'live edit',
      rules: withCacheActive([
        { id: 'r1', name: 'check 1', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.name('eq', 'Wall 1')]) } },
        { id: 'r2', name: 'check 2', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.name('eq', 'Wall 1')]) } },
      ]),
    };
    // Delete Wall 401 in the mutationView during rule 0's progress tick:
    // with mutationView present, applicability is not cached across rules, so rule 1 sees the delete.
    let edited = false;
    const report = await runRuleSet({
      ruleSet,
      models: [{ id: 'm1', store, mutationView: view }],
      onProgress: (p) => {
        if (!edited && p.ruleIndex === 0 && p.phase === 'requirements') {
          edited = true;
          view.deleteEntity(401);
        }
      },
    });
    assert.equal(report.specificationResults[0].applicableCount, 3);
    assert.equal(report.specificationResults[1].applicableCount, 2);
  });

  it('cache lives for one run only: in-place store mutations or replaced host methods are seen by the next run', async () => {
    const store = await parseStep(RICH_IFC);
    let activeFireRating = '1HR';
    const hostStore: IfcDataStore = {
      ...store,
      sourceKind: 'tabular',
      source: asSourceBytes(new Uint8Array(0)),
      properties: {
        ...store.properties,
        getForEntity: (id: number) =>
          id === 401
            ? [{ name: 'Pset_WallCommon', globalId: 'g', properties: [{ name: 'FireRating', value: activeFireRating, type: PropertyValueType.String }] }]
            : [],
      },
    };
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'two runs',
      rules: withCacheActive([
        { id: 'r1', name: 'a', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '3HR')]) } },
        { id: 'r2', name: 'b', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '3HR')]) } },
      ]),
    };
    const run1 = await runRuleSet({ ruleSet, models: [{ id: 'm1', store: hostStore }] });
    assert.equal(run1.specificationResults[0].passedCount, 0);

    // Replace host data and method between runs
    activeFireRating = '3HR';
    hostStore.properties = {
      ...hostStore.properties,
      getForEntity: (id: number) =>
        id === 401
          ? [{ name: 'Pset_WallCommon', globalId: 'g', properties: [{ name: 'FireRating', value: activeFireRating, type: PropertyValueType.String }] }]
          : [],
    };
    const run2 = await runRuleSet({ ruleSet, models: [{ id: 'm1', store: hostStore }] });
    assert.equal(run2.specificationResults[0].passedCount, 1);
    assert.equal(run2.specificationResults[1].passedCount, 1);
  });

  it('preserves mid-scan errors on repeated applicability and requirement reads', async () => {
    const store = await parseStep(RICH_IFC);

    // 1. Lookup that throws on one specific wall (#402) during requirement read
    const throwingStore: IfcDataStore = {
      ...store,
      sourceKind: 'tabular',
      source: asSourceBytes(new Uint8Array(0)),
      properties: {
        ...store.properties,
        getForEntity: (id: number) => {
          if (id === 402) throw new Error('corrupt property record #402');
          return [];
        },
      },
    };
    // 2. Also include two rules whose applicability throws (unsafe regex)
    const rules: InformationRule[] = [
      { id: 'bad-app-1', name: 'unsafe app 1', applicability: appBlock([Rule.name('matches', '(a+)+$')]),
        requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      { id: 'bad-app-2', name: 'unsafe app 2', applicability: appBlock([Rule.name('matches', '(a+)+$')]),
        requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      { id: 'bad-req-1', name: 'throw req 1', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'isSet', '')]) } },
      { id: 'bad-req-2', name: 'throw req 2', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')]) } },
      { id: 'good-after', name: 'good name rule', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
    ];
    const ruleSet: RuleSetFile = { version: 1, name: 'errors', rules: withCacheActive(rules) };
    const report = await runRuleSet({ ruleSet, models: [{ id: 'm1', store: throwingStore }] });
    const ref = await runIndividuallyReference(ruleSet, [{ id: 'm1', store: throwingStore }]);
    assert.deepStrictEqual(report.specificationResults, ref.specs);
    assert.ok(report.specificationResults[0].error);
    assert.equal(report.specificationResults[1].error, report.specificationResults[0].error);
    assert.equal(report.specificationResults[2].applicableCount, 3);
    assert.equal(report.specificationResults[2].error, 'corrupt property record #402');
    assert.equal(report.specificationResults[3].applicableCount, 3);
    assert.equal(report.specificationResults[3].error, 'corrupt property record #402');
    assert.equal(report.specificationResults[4].status, 'pass');
    assert.equal(report.specificationResults[4].passedCount, 3);
  });

  it('does not cache host-callback applicability (listCondition / customGrouping) or damaged rule shapes', async () => {
    const store = await parseStep(RICH_IFC);
    let listCalls = 0;
    let getterReads = 0;
    const ruleWithGetter: FilterRule = { kind: 'ifcType', op: 'in', values: ['IfcWall'] };
    Object.defineProperty(ruleWithGetter, 'exactClass', {
      enumerable: true,
      get() { getterReads++; return false; },
    });

    const models: EvaluatorModel[] = [{
      id: 'm1',
      store,
      listConditions: (expressId) => {
        listCalls++;
        // Flip answer between rules to prove applicability is NOT cached for listCondition
        return listCalls <= 3 ? expressId === 401 : expressId === 402;
      },
    }];

    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'host & damaged',
      rules: withCacheActive([
        { id: 'lc1', name: 'lc 1',
          applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.listCondition({ source: 'attribute', propertyName: 'Name', operator: 'exists', value: '' })]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
        { id: 'lc2', name: 'lc 2',
          applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.listCondition({ source: 'attribute', propertyName: 'Name', operator: 'exists', value: '' })]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
        // Damaged non-finite elevation value -> falls back to uncached path cleanly
        { id: 'nan1', name: 'nan 1', applicability: appBlock([Rule.elevation('gt', Number.NaN)]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
        { id: 'nan2', name: 'nan 2', applicability: appBlock([Rule.elevation('gt', Number.NaN)]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
        // Getter property on applicability rule -> still read on each rule
        { id: 'get1', name: 'get 1', applicability: appBlock([ruleWithGetter]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
        { id: 'get2', name: 'get 2', applicability: appBlock([ruleWithGetter]),
          requirement: { kind: 'element', block: appBlock([Rule.name('contains', '')]) } },
      ]),
    };

    const report = await runRuleSet({ ruleSet, models });
    assert.equal(listCalls, 6, 'listCondition must be evaluated for both rules (3 walls × 2)');
    assert.deepEqual(report.specificationResults[0].entityResults.map((e) => e.expressId), [401]);
    assert.deepEqual(report.specificationResults[1].entityResults.map((e) => e.expressId), [402]);
    assert.equal(report.specificationResults[2].applicableCount, 0);
    assert.equal(report.specificationResults[3].applicableCount, 0);
    assert.ok(getterReads >= 2, 'rule with getter property stays on uncached path');
    assert.equal(report.specificationResults[4].applicableCount, 3);
    assert.equal(report.specificationResults[5].applicableCount, 3);
  });

  it('preserves duplicate record numbers in source buckets identically to uncached evaluation', async () => {
    const store = await parseStep(RICH_IFC);
    // Inject a duplicate expressId into the byType bucket
    const dupByType = new Map(store.entityIndex.byType);
    dupByType.set('IFCWALL', [401, 401, 402]);
    const dupStore: IfcDataStore = {
      ...store,
      entityIndex: { ...store.entityIndex, byType: dupByType },
    };
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'dup ids',
      rules: withCacheActive([
        { id: 'r1', name: 'd1', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '1HR')]) } },
        { id: 'r2', name: 'd2', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '2HR')]) } },
      ]),
    };
    const combined = await runRuleSet({ ruleSet, models: [{ id: 'm1', store: dupStore }] });
    const ref = await runIndividuallyReference(ruleSet, [{ id: 'm1', store: dupStore }]);
    assert.deepStrictEqual(combined.specificationResults, ref.specs);
    assert.deepEqual(combined.specificationResults[1].entityResults.map((e) => e.expressId), [401, 401, 402]);
  });

  it('isolates concurrent runRuleSet calls and replays onProgress / honors AbortSignal on cached applicability', async () => {
    const storeA = await parseStep(RICH_IFC);
    const storeB = await parseStep(RICH_IFC.replace("'1HR'", "'9HR'"));
    const rules: InformationRule[] = [
      { id: 'r1', name: 'a', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '9HR')]) } },
      { id: 'r2', name: 'b', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '9HR')]) } },
      { id: 'r3', name: 'c', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
        requirement: { kind: 'element', block: appBlock([Rule.property('Pset_WallCommon', 'FireRating', 'eq', '1HR')]) } },
    ];
    const ruleSet: RuleSetFile = { version: 1, name: 'concurrent', rules: withCacheActive(rules) };

    const [repA, repB] = await Promise.all([
      runRuleSet({ ruleSet, models: [{ id: 'a', store: storeA }] }),
      runRuleSet({ ruleSet, models: [{ id: 'b', store: storeB }] }),
    ]);
    assert.equal(repA.specificationResults[0].passedCount, 0);
    assert.equal(repB.specificationResults[0].passedCount, 1);
    assert.equal(repA.specificationResults[2].passedCount, 1);
    assert.equal(repB.specificationResults[2].passedCount, 0);

    // onProgress still fires for cached applicability rules, and aborting inside it rejects with AbortError
    const appRulesSeen: number[] = [];
    const controller = new AbortController();
    await assert.rejects(
      runRuleSet({
        ruleSet,
        models: [{ id: 'a', store: storeA }],
        signal: controller.signal,
        onProgress: (p) => {
          if (p.phase === 'applicability') {
            appRulesSeen.push(p.ruleIndex);
            if (p.ruleIndex === 1) controller.abort();
          }
        },
      }),
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
    );
    assert.ok(appRulesSeen.includes(0) && appRulesSeen.includes(1), `expected applicability progress for rules 0 and 1, got ${appRulesSeen}`);
  });

  it('handles table-backed quantities and cyclic aggregation without diverging from reference', async () => {
    const store = await parseStep(RICH_IFC);
    // Add cyclic Aggregates: #250 -> #401 -> #250
    const origGetRelated = store.relationships.getRelated.bind(store.relationships);
    const cyclicStore: IfcDataStore = {
      ...store,
      sourceKind: 'tabular',
      source: asSourceBytes(new Uint8Array(0)),
      quantities: {
        ...store.quantities,
        getForEntity: (id: number) =>
          id === 200
            ? [{ name: 'Qto_WallBaseQuantities', globalId: 'qg', quantities: [{ name: 'Width', value: 0.25, type: QuantityType.Length }] }]
            : [],
      },
      relationships: {
        ...store.relationships,
        getRelated: (entityId, relType, direction) => {
          if (entityId === 250 && direction === 'inverse') return [401];
          return origGetRelated(entityId, relType, direction);
        },
      },
    };
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'cyclic + table qty',
      rules: withCacheActive([
        { id: 'q1', name: 'own qty', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([Rule.quantity('Qto_WallBaseQuantities', 'Width', 'gt', 0.1)]) } },
        { id: 'q2', name: 'type qty', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'Width', 'eq', 0.25), inherit: 'type' }]) } },
        { id: 'q3', name: 'agg qty cyclic', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'MissingQty', 'gt', 0), inherit: 'aggregation' }]) } },
        { id: 'q4', name: 'agg qty cyclic 2', applicability: appBlock([Rule.ifcType(['IfcWall'])]),
          requirement: { kind: 'element', block: appBlock([{ ...Rule.quantity('Qto_WallBaseQuantities', 'Width', 'eq', 0.25), inherit: 'aggregation' }]) } },
      ]),
    };
    const combined = await runRuleSet({ ruleSet, models: [{ id: 'm1', store: cyclicStore }] });
    const ref = await runIndividuallyReference(ruleSet, [{ id: 'm1', store: cyclicStore }]);
    assert.deepStrictEqual(combined.specificationResults, ref.specs);
    assert.equal(combined.specificationResults[0].passedCount, 0);
    assert.equal(combined.specificationResults[1].passedCount, 3);
    assert.equal(combined.specificationResults[2].passedCount, 0);
    assert.equal(combined.specificationResults[3].passedCount, 3);
  });

  it('replays the exact progress event list and honors timer-driven AbortSignal on multi-chunk cached applicability', async () => {
    // 25,000 walls > DEFAULT_CHUNK_SIZE (20,000) so applicability scans span 2 chunks and yield.
    const lines = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('big','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,(#20),#30);",
      "#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);",
      '#21= IFCAXIS2PLACEMENT3D(#22,$,$);', '#22= IFCCARTESIANPOINT((0.,0.,0.));',
      '#30= IFCUNITASSIGNMENT((#31));', '#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#40= IFCLOCALPLACEMENT($,#21);',
    ];
    for (let i = 0; i < 25_000; i++) {
      lines.push(`#${100 + i}= IFCWALL('0W${String(i).padStart(20, '0')}',$,'Wall ${i}',$,$,#40,$,'T${i}',.STANDARD.);`);
    }
    lines.push('ENDSEC;', 'END-ISO-10303-21;', '');
    const store = await parseStep(lines.join('\n'));

    // 1. Exact progress event list parity against the uncached path (single-group + multi-group).
    const multiGroupBlock = {
      groups: [
        { rules: [Rule.ifcType(['IfcWall']), Rule.name('eq', 'Wall 0')], combinator: 'AND' as const },
        { rules: [Rule.ifcType(['IfcWall']), Rule.name('eq', 'Wall 1')], combinator: 'AND' as const },
      ],
      authoredAs: 'chips' as const,
    };
    const progressRules: InformationRule[] = Array.from({ length: 14 }, (_, i) => ({
      id: `p-${i}`,
      name: `P ${i}`,
      applicability: i % 2 === 0
        ? appBlock([Rule.ifcType(['IfcWall']), Rule.name('eq', 'Wall 0')])
        : multiGroupBlock,
      requirement: { kind: 'element', block: appBlock([Rule.name('contains', 'Wall')]) },
    }));
    const ruleSet: RuleSetFile = { version: 1, name: 'progress parity', rules: progressRules };
    const cachedEvents: unknown[] = [];
    const uncachedEvents: unknown[] = [];
    const uncachedView = new MutablePropertyView(null, 'm1');

    await runRuleSet({ ruleSet, models: [{ id: 'm1', store }], onProgress: (p) => cachedEvents.push({ ...p }) });
    await runRuleSet({ ruleSet, models: [{ id: 'm1', store, mutationView: uncachedView }], onProgress: (p) => uncachedEvents.push({ ...p }) });
    assert.deepStrictEqual(cachedEvents, uncachedEvents, 'cached progress events must match uncached event list exactly');

    // 2. Timer-driven abort mid-run across 500 cached rules that match ~1,111 walls (< ENTITY_CHUNK_SIZE=2000,
    //    so requirement checking never yields — only applicability-hit yielding allows the timer to fire).
    const abortRules: InformationRule[] = Array.from({ length: 500 }, (_, i) => ({
      id: `a-${i}`,
      name: `A ${i}`,
      applicability: appBlock([Rule.ifcType(['IfcWall']), Rule.name('startsWith', 'Wall 10')]),
      requirement: { kind: 'element', block: appBlock([Rule.name('contains', 'Wall')]) },
    }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10);
    try {
      await assert.rejects(
        runRuleSet({ ruleSet: { version: 1, name: 'timer abort', rules: abortRules }, models: [{ id: 'm1', store }], signal: controller.signal }),
        (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
      );
    } finally {
      clearTimeout(timer);
    }
  });
});
