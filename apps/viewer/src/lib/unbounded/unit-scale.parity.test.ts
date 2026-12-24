/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit scout of the streamed scan against the length vectors the native reader and
 * `@ifc-lite/parser` are held to (`rust/core/tests/unit_scale_parity.rs`).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { DecodedStepRecord } from './step-record-decode.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import { hydrateEntitySets } from './unbounded-hydration-extract.js';

interface LengthVector {
  name: string;
  ifc: string;
  lengthUnitScale: number;
  /** Set when a conversion factor is unusable: geometry refuses the unit. */
  unusableFactor?: number;
}

const { cases }: { cases: LengthVector[] } = JSON.parse(
  readFileSync(new URL('../../../../../rust/core/tests/fixtures/unit_scale_vectors.json', import.meta.url), 'utf8'),
);
const enc = new TextEncoder();
const header = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n";

describe('length unit shared vectors (#14664)', () => {
  it('carries the whole fixture', () => {
    assert.equal(cases.length, 22);
    assert.ok(cases.some(({ unusableFactor }) => unusableFactor !== undefined));
  });
  for (const { name, ifc, lengthUnitScale, unusableFactor } of cases) {
    it(name, () => {
      // The whole file in the head, and the same records in the tail behind a head without any.
      for (const units of [detectUnitsFromHeadTail(enc.encode(ifc), new Uint8Array()),
        detectUnitsFromHeadTail(enc.encode(header), enc.encode(ifc.slice(ifc.indexOf('DATA;\n') + 6)))]) {
        assert.ok(Math.abs(units.lengthScale / lengthUnitScale - 1) < 1e-12, `${units.lengthScale}`);
        assert.equal(units.lengthUnitRefused, unusableFactor !== undefined);
      }
    });
  }
});

describe('units of a streamed file (#14664)', () => {
  const chain = (kind: string, si: string) => [
    "#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);", '#2=IFCUNITASSIGNMENT((#3));',
    ...[0, 1, 2, 3, 4].flatMap(k => [
      `#${3 + 2 * k}=IFCCONVERSIONBASEDUNIT(#90,.${kind}.,'U${k}',#${4 + 2 * k});`,
      `#${4 + 2 * k}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${k ? '2.' : '0.5'}),#${k < 4 ? 5 + 2 * k : 80});`,
    ]),
    `#80=IFCSIUNIT(*,.${kind}.,$,.${si}.);`,
  ];
  const read = (head: string[], tail: string[]) =>
    detectUnitsFromHeadTail(enc.encode(header + head.join('\n')), enc.encode(tail.join('\n') + 'ENDSEC;'));

  it('follows a unit through four others, wherever the slices cut the chain', () => {
    const length = chain('LENGTHUNIT', 'METRE');
    const angle = chain('PLANEANGLEUNIT', 'RADIAN');
    for (let cut = 0; cut <= length.length; cut++) {
      assert.equal(read(length.slice(0, cut), length.slice(cut)).lengthScale, 8, `cut at ${cut}`);
      assert.equal(read(angle.slice(0, cut), angle.slice(cut)).planeAngleToRadians, 8, `cut at ${cut}`);
    }
  });

  it('assumes a metre and a degree as before when a record lies in neither slice, and refuses nothing', () => {
    const length = chain('LENGTHUNIT', 'METRE');
    const angle = chain('PLANEANGLEUNIT', 'RADIAN');
    // Each record of the chain but the project, which the next test leaves out.
    for (let gap = 1; gap < length.length; gap++) {
      const without = (records: string[]) => records.filter((_, k) => k !== gap);
      const units = read([], without(length));
      assert.deepEqual([units.lengthScale, units.lengthUnitRefused], [1, false], length[gap]);
      assert.equal(read([], without(angle)).planeAngleToRadians, Math.PI / 180, angle[gap]);
    }
    // The size that the name of such a unit tells, also inside a chain.
    const named = (name: string, kind: string) => [
      "#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3));",
      `#3=IFCCONVERSIONBASEDUNIT(#90,.${kind}.,'TWO',#4);#4=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(2.),#5);`,
      `#5=IFCCONVERSIONBASEDUNIT(#90,.${kind}.,'${name}',#6);`,
    ];
    assert.ok(Math.abs(read([], named('US Survey Foot', 'LENGTHUNIT')).lengthScale / (2400 / 3937) - 1) < 1e-12);
    assert.ok(Math.abs(read([], named('DEGREE', 'PLANEANGLEUNIT')).planeAngleToRadians / (Math.PI / 90) - 1) < 1e-12);
  });

  it('takes the units it can find when the project lies in neither slice', () => {
    const length = chain('LENGTHUNIT', 'METRE');
    const assigned = read([], length.slice(1));
    // It cannot know that the project has no angle unit.
    assert.deepEqual([assigned.lengthScale, assigned.planeAngleToRadians], [8, Math.PI / 180]);
    const zero = [...length.slice(1, 3), '#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#80);', length.at(-1)!];
    assert.equal(read([], zero).lengthUnitRefused, true);
    // A unit that nothing assigns may be that of one property.
    assert.equal(read([], zero.slice(1)).lengthUnitRefused, false);
  });

  it('knows that a project without an angle unit uses the radian once it has seen all of its units', () => {
    const units = [
      "#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3,#4,#5,#6));", '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#4=IFCDERIVEDUNIT((#7),.VOLUMETRICFLOWRATEUNIT.,$);', "#5=IFCMONETARYUNIT('CHF');",
      "#6=IFCCONTEXTDEPENDENTUNIT(#90,.LUMINOUSFLUXUNIT.,'each');",
    ];
    assert.equal(read([], units).planeAngleToRadians, 1);
    assert.equal(read([], units.slice(0, -1)).planeAngleToRadians, Math.PI / 180, 'the missing unit may be the angle');
  });

  it('is not misled by a unit of another kind that lies in neither slice', () => {
    const units = [
      "#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#70,#3,#5));",
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', '#5=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);',
    ];
    const { lengthScale, planeAngleToRadians, lengthUnitRefused } = read([], units);
    assert.deepEqual([lengthScale, planeAngleToRadians, lengthUnitRefused], [0.001, 1, false]);
  });

  it('still shows the unit of a single property as unknown when it cannot be resolved', async () => {
    const records = new Map<number, DecodedStepRecord>();
    const add = (text: string) => {
      const [, id, upperType, body] = /^#(\d+)=(\w+)(.*);$/.exec(text)!;
      records.set(Number(id), { expressId: Number(id), upperType: upperType!, body: body!, localOffset: 0 });
    };
    // Unit #3 is the chain, #60 names itself, #70 has a factor of zero.
    for (const text of [...chain('LENGTHUNIT', 'METRE').slice(2),
      "#60=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'LOOPED',#61);", '#61=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.5),#60);',
      "#70=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'ZERO',#71);", '#71=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#80);',
      ...[3, 60, 70].flatMap(unit => [
        `#${200 + unit}=IFCPROPERTYSINGLEVALUE('P${unit}',$,IFCLENGTHMEASURE(5.),#${unit});`,
        `#${300 + unit}=IFCQUANTITYLENGTH('Q${unit}',$,#${unit},5.,$);`,
      ]),
      "#100=IFCPROPERTYSET('p',$,'Pset',$,(#203,#260,#270));", "#101=IFCELEMENTQUANTITY('q',$,'Qto',$,$,(#303,#360,#370));",
    ]) add(text);
    const sets = await hydrateEntitySets([100, 101], [], async ids => ({
      records: new Map(ids.flatMap(id => records.has(id) ? [[id, records.get(id)!] as const] : [])), usedBytes: 0, truncated: false,
    }));
    assert.deepEqual(sets.propertySets[0]?.properties.map(p => [p.unit, p.unitSiScale]), [['#3', undefined], ['#60', undefined], ['#70', undefined]]);
    assert.deepEqual(sets.quantitySets[0]?.quantities.map(q => [q.explicitUnitUnresolved, q.explicitUnitSiScale]),
      [[true, undefined], [true, undefined], [true, undefined]]);
  });
});
