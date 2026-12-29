/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit scout of the streamed scan against the length vectors the native reader and
 * `@ifc-lite/parser` are held to (`rust/core/tests/unit_scale_parity.rs`).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { DecodedStepRecord } from './step-record-decode.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import { hydrateEntitySets } from './unbounded-hydration-extract.js';

interface LengthVector {
  name: string;
  ifc: string;
  lengthUnitScale: number;
  /** Set when a conversion factor is unusable: geometry refuses the unit. */
  unusableFactor?: number;
  /** An SI prefix in the chain that IFC does not define: the unit is read without it and reported. */
  unknownPrefix?: string;
}

const { cases }: { cases: LengthVector[] } = JSON.parse(
  readFileSync(new URL('../../../../../rust/core/tests/fixtures/unit_scale_vectors.json', import.meta.url), 'utf8'),
);
const enc = new TextEncoder();
const header = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n";

/** `run`, and the unknown SI prefixes it wrote to the console. */
function withReports<T>(run: () => T): { value: T; reports: string[] } {
  const warn = mock.method(console, 'warn', (..._args: unknown[]) => undefined);
  try {
    const value = run();
    return { value, reports: warn.mock.calls.flatMap(call => /SI prefix "(.*?)"/.exec(String(call.arguments[0]))?.[1] ?? []) };
  } finally {
    warn.mock.restore();
  }
}

describe('length unit shared vectors (#14664)', () => {
  let ran = 0;
  for (const { name, ifc, lengthUnitScale, unusableFactor, unknownPrefix } of cases) {
    it(name, () => {
      ran++;
      // The whole file in the head, and the same records in the tail behind a head without any.
      for (const [head, tail] of [[ifc, ''], [header, ifc.slice(ifc.indexOf('DATA;\n') + 6)]] as const) {
        const { value: units, reports } = withReports(() => detectUnitsFromHeadTail(enc.encode(head), enc.encode(tail)));
        assert.ok(Math.abs(units.lengthScale / lengthUnitScale - 1) < 1e-12, `${units.lengthScale}`);
        assert.equal(units.lengthUnitRefused, unusableFactor !== undefined);
        assert.deepEqual(reports, unknownPrefix === undefined ? [] : [unknownPrefix]);
      }
    });
  }
  it('has run every case, unusable factors and unknown prefixes among them', () => {
    assert.ok(cases.some(({ unusableFactor }) => unusableFactor !== undefined));
    assert.ok(cases.some(({ unknownPrefix }) => unknownPrefix !== undefined));
    assert.equal(ran, cases.length);
  });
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

  it('defers length warnings and refusal until the index resolves a scout gap (#15458)', t => {
    const warn = t.mock.method(console, 'warn', (..._args: unknown[]) => undefined);
    const length = chain('LENGTHUNIT', 'METRE');
    // Leave the project in place and omit each link of its chain in turn.
    for (let gap = 1; gap < length.length; gap++) {
      const without = (records: string[]) => records.filter((_, k) => k !== gap);
      const units = read([], without(length));
      assert.equal(units.lengthUnitPending, true, length[gap]);
      assert.equal(warn.mock.callCount(), 0, length[gap]);
      assert.deepEqual([units.lengthScale, units.lengthUnitRefused, units.unitReports], [1, false, []], length[gap]);
    }
    const whole = detectUnitsFromHeadTail(enc.encode(header + length.slice(0, -1).join('\n') + 'ENDSEC;'), new Uint8Array());
    assert.equal(whole.lengthUnitPending, undefined);
    assert.equal(whole.lengthUnitRefused, true);
    assert.equal(whole.unitReports.length, 1);
    assert.equal(warn.mock.callCount(), 1);
  });

  it('assumes a degree when an angle record lies in neither slice', () => {
    const angle = chain('PLANEANGLEUNIT', 'RADIAN');
    for (let gap = 1; gap < angle.length; gap++) {
      assert.equal(read([], angle.filter((_, k) => k !== gap)).planeAngleToRadians, Math.PI / 180, angle[gap]);
    }
  });

  // TWO is two of the unit with a name, whose own chain is #6 to #9.
  const named = (name: string, kind: string, own: string[], assigned = '#3') => read([], [
    `#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((${assigned}));`,
    `#3=IFCCONVERSIONBASEDUNIT(#90,.${kind}.,'TWO',#4);#4=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(2.),#5);`,
    `#5=IFCCONVERSIONBASEDUNIT(#90,.${kind}.,'${name}',#6);`, ...own,
  ]);
  const hop = "#6=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(4.),#7);";
  const below = "#7=IFCCONVERSIONBASEDUNIT(#90,$KIND,'CUSTOM',#8);";

  it('takes the size that a name tells when the chain below that unit has a gap, however far down', () => {
    for (const [name, kind, size] of [['US Survey Foot', 'LENGTHUNIT', 1200 / 3937], [' Foot ', 'LENGTHUNIT', 0.3048],
      ['DEGREE', 'PLANEANGLEUNIT', Math.PI / 180]] as const) {
      const custom = below.replace('$KIND', `.${kind}.`);
      const chains = [[], [hop], [hop, custom], [hop, custom, '#8=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(5.),#9);']];
      for (const [k, own] of chains.entries()) {
        for (const [assigned, factor] of [['#3', 2], ['#5', 1]] as const) {
          const units = named(name, kind, own, assigned);
          const scale = kind === 'LENGTHUNIT' ? units.lengthScale : units.planeAngleToRadians;
          assert.ok(Math.abs(scale / (factor * size) - 1) < 1e-12, `${name} ${assigned}, ${k} records below: ${scale}`);
          assert.equal(units.lengthUnitRefused, false);
        }
      }
    }
  });

  it('keeps the factor of a unit with a name when it is complete, and refuses it when it is zero', () => {
    const metre = '#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
    assert.equal(named('US SURVEY FOOT', 'LENGTHUNIT', [hop, metre]).lengthScale, 8);
    assert.equal(named('DEGREE', 'PLANEANGLEUNIT', [hop, '#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);']).planeAngleToRadians, 8);
    const zero = '#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#7);';
    const zeroBelow = [hop, below.replace('$KIND', '.LENGTHUNIT.'), '#8=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#9);'];
    for (const own of [[zero, metre], [zero], zeroBelow]) {
      assert.equal(named('US SURVEY FOOT', 'LENGTHUNIT', own).lengthUnitRefused, true, own.join(''));
    }
  });

  it('goes on to the next unit behind one that cannot be used, with and without a gap in that one', () => {
    const assigned = (units: string) => `#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((${units}));`;
    const angle = [assigned('#3,#10'), '#10=IFCSIUNIT(*,.PLANEANGLEUNIT.,.MILLI.,.RADIAN.);',
      "#3=IFCCONVERSIONBASEDUNIT($,.PLANEANGLEUNIT.,'MINUTE',#4);", '#4=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.),#9);',
      '#9=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);'];
    // Whole, then without #9, without #4 and without the unit itself.
    for (let kept = angle.length; kept > 1; kept--) assert.equal(read([], angle.slice(0, kept)).planeAngleToRadians, 0.001, `${kept} records`);
    const length = [assigned('#3,#6'), '#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', "#3=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUSTOM',$);"];
    for (const records of [length, length.slice(0, 2)]) {
      const { lengthScale, lengthUnitRefused } = read([], records);
      assert.deepEqual([lengthScale, lengthUnitRefused], [0.001, false], `${records.length} records`);
    }
    // A factor that is there and unusable ends the search: the next unit does not say what the first one is.
    const zero = [assigned('#3,#6'), length[1]!, "#3=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUSTOM',#4);", '#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#5);'];
    assert.equal(read([], zero).lengthUnitRefused, true);
  });

  it('does not lend a name to a gap elsewhere', () => {
    // The unit in the gap may be the length, and the name in front of it is that of an angle.
    const units = read([], ["#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#5,#70));",
      "#5=IFCCONVERSIONBASEDUNIT(#90,.PLANEANGLEUNIT.,'DEGREE',#6);"]);
    assert.deepEqual([units.lengthScale, units.lengthUnitRefused], [1, false]);
    assert.ok(Math.abs(units.planeAngleToRadians / (Math.PI / 180) - 1) < 1e-12);
    // A degree that the file calls a length has no size as one.
    assert.equal(named('DEGREE', 'LENGTHUNIT', [hop]).lengthScale, 1);
  });

  it('never takes a record of its own for one that the file names and the slices lack', () => {
    const top = 0xffffffff;
    const two = `#3=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'TWO',#4);#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(2.),#${top});`;
    const degree = "#5=IFCCONVERSIONBASEDUNIT(#90,.PLANEANGLEUNIT.,'DEGREE',#6);";
    const project = "#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3,#5));";
    // Without the project the scan makes up that record too.
    assert.deepEqual([[project, two, degree], [two, degree]].map(records => read([], records).lengthScale), [1, 1]);
  });

  it('keeps units provisional when the project lies in neither slice (#15458)', () => {
    assert.equal(read([], []).lengthUnitPending, true);
    const length = chain('LENGTHUNIT', 'METRE');
    const assigned = read([], length.slice(1));
    assert.equal(assigned.lengthUnitPending, true);
    // It cannot know that the project has no angle unit.
    assert.deepEqual([assigned.lengthScale, assigned.planeAngleToRadians], [8, Math.PI / 180]);
    const zero = [...length.slice(1, 3), '#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#80);', length.at(-1)!];
    const pending = read([], zero);
    assert.equal(pending.lengthUnitPending, true);
    assert.equal(pending.lengthUnitRefused, false);
    const whole = (records: string[]) => detectUnitsFromHeadTail(enc.encode(header + records.join('\n') + 'ENDSEC;'), new Uint8Array());
    assert.equal(whole(zero).lengthUnitPending, undefined);
    assert.equal(whole(zero).lengthUnitRefused, true);
    // A unit that nothing assigns may be that of one property.
    assert.equal(whole(zero.slice(1)).lengthUnitRefused, false);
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
    const { lengthScale, planeAngleToRadians, lengthUnitRefused, lengthUnitPending } = read([], units);
    assert.deepEqual([lengthScale, planeAngleToRadians, lengthUnitRefused], [0.001, 1, false]);
    assert.equal(lengthUnitPending, true, '#15458 the unread #70 may be the first length unit');
  });

  it('never draws in a product that overflows or rounds to zero: a length is refused, an angle unit skipped', () => {
    for (const factor of ['1.E200', '1.E-200']) {
      const twice = (kind: string, si: string, id: number) => [
        `#${id}=IFCCONVERSIONBASEDUNIT($,.${kind}.,'OUTER',#${id + 1});#${id + 1}=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(${factor}),#${id + 2});`,
        `#${id + 2}=IFCCONVERSIONBASEDUNIT($,.${kind}.,'INNER',#${id + 3});#${id + 3}=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(${factor}),#${id + 4});`,
        `#${id + 4}=IFCSIUNIT(*,.${kind}.,.BANANA.,.${si}.);`,
      ];
      const { lengthScale, lengthUnitRefused, planeAngleToRadians } = read([], [
        '#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3,#13));',
        ...twice('LENGTHUNIT', 'METRE', 3), ...twice('PLANEANGLEUNIT', 'RADIAN', 13)]);
      assert.deepEqual([lengthScale, lengthUnitRefused, planeAngleToRadians], [1, true, 1], factor);
    }
  });

  it('reports each unit with an unknown SI prefix once, also when a gap makes it read twice', () => {
    const { value: units, reports } = withReports(() => read([], [
      '#1=IFCPROJECT($,$,$,$,$,$,$,$,#2);#2=IFCUNITASSIGNMENT((#3,#4));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.);', '#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,.CHERRY.,.RADIAN.);']));
    assert.deepEqual([units.lengthScale, units.planeAngleToRadians], [1, 1]);
    assert.deepEqual(units.unitReports, [
      'units: Unrecognized SI prefix "BANANA", defaulting to meters (unconfirmed — see issue #2104)',
      'units: Unrecognized SI prefix "CHERRY" on unit #4, reading the unit without a prefix',
    ]);
    assert.deepEqual(reports, ['BANANA', 'CHERRY']);
    const gap = withReports(() => named('US SURVEY FOOT', 'LENGTHUNIT', ['#9=IFCSIUNIT(*,.PLANEANGLEUNIT.,.CHERRY.,.RADIAN.);'], '#5,#9'));
    assert.deepEqual([gap.reports, gap.value.unitReports.length], [['CHERRY'], 1]);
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
