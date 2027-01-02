/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import {
  Rule,
  parseRuleSetFile,
  readSubjectWhole,
  runRuleSet,
  type InformationRule,
  type RuleSetFile,
} from '../index.js';

const HEADER = `ISO-10303-21;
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
#30= IFCUNITASSIGNMENT((#31,#33));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#32= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#33= IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#40= IFCLOCALPLACEMENT($,#21);
`;
const FOOTER = `ENDSEC;
END-ISO-10303-21;
`;

async function parse(body: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(HEADER + body + FOOTER);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

async function run(store: IfcDataStore, rule: InformationRule) {
  const ruleSet: RuleSetFile = { version: 1, name: 'test', rules: [rule] };
  return (await runRuleSet({ ruleSet, models: [{ id: 'm1', store }] })).specificationResults[0];
}

const wallApp = { groups: [{ rules: [Rule.ifcType(['IfcWall'])], combinator: 'AND' as const }], authoredAs: 'chips' as const };
const doorApp = { groups: [{ rules: [Rule.ifcType(['IfcDoor'])], combinator: 'AND' as const }], authoredAs: 'chips' as const };

describe('explicit property units and mixed-unit guards (#15611)', () => {
  it('preserves explicit property units and refuses mixed-unit aggregates', async () => {
    const store = await parse(`
#101= IFCWALL('0Wall000000000000000101',$,'Wall-M',$,$,#40,$,'tag',$);
#102= IFCWALL('0Wall000000000000000102',$,'Wall-MM',$,$,#40,$,'tag',$);
#110= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),#31);
#111= IFCPROPERTYSET('0Pset000000000000000111',$,'Pset_X',$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000112A',$,$,$,(#101),#111);
#120= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1000.),#32);
#121= IFCPROPERTYSET('0Pset000000000000000121',$,'Pset_X',$,(#120));
#122= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000122A',$,$,$,(#102),#121);
`);

    const subject = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Width' };
    const readM = readSubjectWhole(subject, { store, expressId: 101 });
    const readMM = readSubjectWhole(subject, { store, expressId: 102 });
    assert.deepEqual(readM.valueUnits, ['m']);
    assert.deepEqual(readM.valueSiScales, [1]);
    assert.deepEqual(readMM.valueUnits, ['mm']);
    assert.deepEqual(readMM.valueSiScales, [0.001]);

    const spec = await run(store, {
      id: 'r-sum-mixed',
      name: 'sum width',
      applicability: wallApp,
      requirement: { kind: 'aggregate', fn: 'sum', subject, op: 'eq', value: 1001 },
    });
    assert.equal(spec.status, 'fail');
    assert.equal(spec.setResults?.[0].passed, false);
    assert.equal(spec.setResults?.[0].failureReason, 'mismatch');
    assert.match(spec.setResults?.[0].actual ?? '', /mixed units.*m.*mm/);
  });

  it('passes consistent-unit property aggregates and refuses unitful mixed with unitless', async () => {
    const consistent = await parse(`
#101= IFCWALL('0Wall000000000000000101',$,'Wall-1',$,$,#40,$,'tag',$);
#102= IFCWALL('0Wall000000000000000102',$,'Wall-2',$,$,#40,$,'tag',$);
#110= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),#31);
#111= IFCPROPERTYSET('0Pset000000000000000111',$,'Pset_X',$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000112A',$,$,$,(#101),#111);
#120= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(2.),#31);
#121= IFCPROPERTYSET('0Pset000000000000000121',$,'Pset_X',$,(#120));
#122= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000122A',$,$,$,(#102),#121);
`);
    const subject = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Width' };
    const passSpec = await run(consistent, {
      id: 'r-sum-ok',
      name: 'sum consistent',
      applicability: wallApp,
      requirement: { kind: 'aggregate', fn: 'sum', subject, op: 'eq', value: 3 },
    });
    assert.equal(passSpec.status, 'pass');
    assert.equal(passSpec.setResults?.[0].actual, '3 m');

    const mixedUnitless = await parse(`
#101= IFCWALL('0Wall000000000000000101',$,'Wall-1',$,$,#40,$,'tag',$);
#102= IFCWALL('0Wall000000000000000102',$,'Wall-2',$,$,#40,$,'tag',$);
#110= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),#31);
#111= IFCPROPERTYSET('0Pset000000000000000111',$,'Pset_X',$,(#110));
#112= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000112A',$,$,$,(#101),#111);
#120= IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(1000.),$);
#121= IFCPROPERTYSET('0Pset000000000000000121',$,'Pset_X',$,(#120));
#122= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000122A',$,$,$,(#102),#121);
`);
    const failSpec = await run(mixedUnitless, {
      id: 'r-sum-unitless',
      name: 'sum unitful + unitless',
      applicability: wallApp,
      requirement: { kind: 'aggregate', fn: 'sum', subject, op: 'eq', value: 1001 },
    });
    assert.equal(failSpec.status, 'fail');
    assert.equal(failSpec.setResults?.[0].failureReason, 'mismatch');
  });

  it('normalizes compatible units before numeric compare, rejects incompatible dimensions, and keeps attribute-vs-quantity compare working', async () => {
    const store = await parse(`
#101= IFCWALL('0Wall000000000000000101',$,'Wall-Cmp',$,$,#40,$,'tag',$);
#110= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1000.),#32);
#111= IFCPROPERTYSINGLEVALUE('Limit',$,IFCLENGTHMEASURE(2.),#31);
#112= IFCPROPERTYSINGLEVALUE('EqualLimit',$,IFCLENGTHMEASURE(1.),#31);
#113= IFCPROPERTYSINGLEVALUE('Area',$,IFCAREAMEASURE(2.),#33);
#114= IFCPROPERTYSINGLEVALUE('Plain',$,IFCREAL(1000.),$);
#115= IFCPROPERTYSET('0Pset000000000000000115',$,'Pset_X',$,(#110,#111,#112,#113,#114));
#116= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000116A',$,$,$,(#101),#115);
#150= IFCDOOR('0Door000000000000000150',$,'Door-1',$,$,#40,$,'tag',2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);
#151= IFCQUANTITYLENGTH('Width',$,$,0.9,$);
#152= IFCELEMENTQUANTITY('0Qto000000000000000152',$,'Qto_DoorBaseQuantities',$,'Base',(#151));
#153= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000153A',$,$,$,(#150),#152);
`);
    const width = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Width' };
    const limit = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Limit' };
    const eqLimit = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'EqualLimit' };
    const area = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Area' };
    const plain = { kind: 'property' as const, setName: 'Pset_X', propertyName: 'Plain' };

    const gtFail = await run(store, {
      id: 'cmp-gt', name: '1000 mm > 2 m must fail', applicability: wallApp,
      requirement: { kind: 'compare', left: width, right: limit, op: 'gt' },
    });
    assert.equal(gtFail.entityResults[0].passed, false);
    assert.equal(gtFail.entityResults[0].requirementResults[0].failureReason, 'mismatch');

    const ltPass = await run(store, {
      id: 'cmp-lt', name: '1000 mm < 2 m must pass', applicability: wallApp,
      requirement: { kind: 'compare', left: width, right: limit, op: 'lt' },
    });
    assert.equal(ltPass.entityResults[0].passed, true);

    const eqPass = await run(store, {
      id: 'cmp-eq', name: '1000 mm == 1 m must pass', applicability: wallApp,
      requirement: { kind: 'compare', left: width, right: eqLimit, op: 'eq' },
    });
    assert.equal(eqPass.entityResults[0].passed, true);

    const dimFail = await run(store, {
      id: 'cmp-dim', name: '1000 mm < 2 m2 must fail', applicability: wallApp,
      requirement: { kind: 'compare', left: width, right: area, op: 'lt' },
    });
    assert.equal(dimFail.entityResults[0].passed, false);
    assert.equal(dimFail.entityResults[0].requirementResults[0].failureReason, 'mismatch');

    // One-sided unit preserves raw numeric comparison (e.g. unitless property or IFC attribute vs quantity).
    const oneSidedRaw = await run(store, {
      id: 'cmp-one-sided', name: '1000 mm == 1000 (unitless) compares raw', applicability: wallApp,
      requirement: { kind: 'compare', left: width, right: plain, op: 'eq' },
    });
    assert.equal(oneSidedRaw.entityResults[0].passed, true);

    const doorAttrVsQty = await run(store, {
      id: 'cmp-door-overall',
      name: 'OverallWidth equals Qto_DoorBaseQuantities.Width',
      applicability: doorApp,
      requirement: {
        kind: 'compare',
        left: { kind: 'attribute', name: 'OverallWidth' },
        right: { kind: 'quantity', setName: 'Qto_DoorBaseQuantities', quantityName: 'Width' },
        op: 'eq',
      },
    });
    assert.equal(doorAttrVsQty.entityResults[0].passed, true);
  });
});

describe('runtime single-valued contract rejects multi-matches without breaking single-match regex rules (#15612)', () => {
  it('saved regex selector matching one value parses via parseRuleSetFile and passes aggregate and compare', async () => {
    const store = await parse(`
#301= IFCWALL('0Wall000000000000000301',$,'Wall-Common',$,$,#40,$,'tag',$);
#310= IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(2.),#31);
#311= IFCPROPERTYSINGLEVALUE('Limit',$,IFCLENGTHMEASURE(3.),#31);
#312= IFCPROPERTYSET('0Pset000000000000000312',$,'Pset_WallCommon',$,(#310,#311));
#313= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000313A',$,$,$,(#301),#312);
`);
    const regexSetSubject = {
      kind: 'property' as const,
      setName: '^Pset_.*Common$',
      setNameKind: 'regex' as const,
      propertyName: 'Width',
    };
    const parsed = parseRuleSetFile({
      version: 1,
      name: 'saved-regex',
      rules: [
        {
          id: 'r-agg',
          name: 'single-match regex avg',
          applicability: wallApp,
          requirement: { kind: 'aggregate', fn: 'avg', subject: regexSetSubject, op: 'eq', value: 2 },
        },
        {
          id: 'r-cmp',
          name: 'single-match regex compare',
          applicability: wallApp,
          requirement: {
            kind: 'compare',
            left: regexSetSubject,
            right: { kind: 'property', setName: 'Pset_WallCommon', propertyName: 'Limit' },
            op: 'lt',
          },
        },
      ],
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const report = await runRuleSet({ ruleSet: parsed.file, models: [{ id: 'm1', store }] });
    assert.equal(report.specificationResults[0].status, 'pass');
    assert.equal(report.specificationResults[1].status, 'pass');
  });

  it('runtime aggregate and compare reject ambiguous multi-match subjects regardless of member order', async () => {
    const forward = await parse(`
#201= IFCWALL('0Wall000000000000000201',$,'Wall-Multi',$,$,#40,$,'tag',$);
#210= IFCQUANTITYLENGTH('WidthA',$,$,2.,$);
#211= IFCQUANTITYLENGTH('WidthB',$,$,4.,$);
#212= IFCQUANTITYLENGTH('Limit',$,$,3.,$);
#213= IFCELEMENTQUANTITY('0Qto000000000000000213',$,'Qto_X',$,'Base',(#210,#211,#212));
#214= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000214A',$,$,$,(#201),#213);
`);
    const reversed = await parse(`
#201= IFCWALL('0Wall000000000000000201',$,'Wall-Multi',$,$,#40,$,'tag',$);
#210= IFCQUANTITYLENGTH('WidthB',$,$,4.,$);
#211= IFCQUANTITYLENGTH('WidthA',$,$,2.,$);
#212= IFCQUANTITYLENGTH('Limit',$,$,3.,$);
#213= IFCELEMENTQUANTITY('0Qto000000000000000213',$,'Qto_X',$,'Base',(#210,#211,#212));
#214= IFCRELDEFINESBYPROPERTIES('0Rel0000000000000214A',$,$,$,(#201),#213);
`);
    const regexSubject = {
      kind: 'quantity' as const,
      setName: 'Qto_X',
      quantityName: '^Width[AB]$',
      quantityNameKind: 'regex' as const,
    };
    const limitSubject = { kind: 'quantity' as const, setName: 'Qto_X', quantityName: 'Limit' };

    for (const store of [forward, reversed]) {
      const avgSpec = await run(store, {
        id: 'r-avg',
        name: 'impossible avg >= 5 must fail',
        applicability: wallApp,
        requirement: { kind: 'aggregate', fn: 'avg', subject: regexSubject, op: 'gte', value: 5 },
      });
      assert.equal(avgSpec.status, 'fail');
      assert.equal(avgSpec.setResults?.[0].passed, false);
      assert.equal(avgSpec.setResults?.[0].failureReason, 'mismatch');
      assert.equal(avgSpec.entityResults[0]?.requirementResults[0].failureReason, 'mismatch');

      const cmpSpec = await run(store, {
        id: 'r-cmp',
        name: 'ambiguous compare must fail in both orders',
        applicability: wallApp,
        requirement: { kind: 'compare', left: regexSubject, right: limitSubject, op: 'gt' },
      });
      assert.equal(cmpSpec.status, 'fail');
      assert.equal(cmpSpec.entityResults[0].passed, false);
      assert.equal(cmpSpec.entityResults[0].requirementResults[0].failureReason, 'mismatch');
    }

    // Control: single-valued literal subjects still pass cleanly.
    const singleAvg = await run(forward, {
      id: 'r-single-avg',
      name: 'single width avg',
      applicability: wallApp,
      requirement: {
        kind: 'aggregate', fn: 'avg',
        subject: { kind: 'quantity', setName: 'Qto_X', quantityName: 'WidthA' },
        op: 'eq', value: 2,
      },
    });
    assert.equal(singleAvg.status, 'pass');
  });
});
