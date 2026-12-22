/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the shared unit-verdict cases cannot say: how many records are read for
 * a hostile unit, and that `normalize` still rescales a model of several projects.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityExtractor, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { readDeclaredUnits } from './merged-declared-units.js';
import { MergedExporter } from './merged-exporter.js';

const parse = (lines: string[]): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`,
).buffer as ArrayBuffer);

const project = (id: number, units: string) => [
  `#${id}=IFCUNITASSIGNMENT((${units}));`,
  `#${id + 1}=IFCPROJECT('${String(id).padEnd(22, '0')}',$,'P',$,$,$,$,$,#${id});`,
];

/** The declared volume unit, read with at most `limit` records, so a walk without a bound fails here instead of running on. */
async function volumeUnit(lines: string[], limit = 300) {
  const store = await parse([...lines, ...project(900, '#1')]);
  const extract = EntityExtractor.prototype.extractEntity;
  let reads = 0;
  vi.spyOn(EntityExtractor.prototype, 'extractEntity').mockImplementation(function (this: EntityExtractor, ref) {
    if (++reads > limit) throw new Error(`more than ${limit} records read for one unit`);
    return extract.call(this, ref);
  });
  return readDeclaredUnits(store)[0].get('VOLUMEUNIT');
}

const elements = (from: number, count: number, unit: number) =>
  Array.from({ length: count }, (_, i) => `#${from + i}=IFCDERIVEDUNITELEMENT(#${unit},1);`);
const refs = (from: number, count: number) => Array.from({ length: count }, (_, i) => `#${from + i}`).join(',');

describe('the records read for one declared unit', () => {
  afterEach(() => vi.restoreAllMocks());

  it('are few when a unit is made of itself ten times over', async () => {
    const unit = await volumeUnit([
      "#1=IFCCONVERSIONBASEDUNIT(#2,.VOLUMEUNIT.,'CASK',#3);",
      '#2=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);',
      '#3=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(1.),#4);',
      `#4=IFCDERIVEDUNIT((${refs(10, 10)}),.USERDEFINED.,'cask');`,
      ...elements(10, 10, 1),
    ]);
    expect(unit).toEqual({ scale: NaN, name: 'CASK' });
  });

  it('are few when every unit is made of the next one three times over', async () => {
    const levels = Array.from({ length: 12 }, (_, level) => [
      `#${100 + level * 10}=IFCDERIVEDUNIT((${refs(101 + level * 10, 3)}),.USERDEFINED.,'d');`,
      ...elements(101 + level * 10, 3, level === 11 ? 5 : 110 + level * 10),
    ]).flat();
    const unit = await volumeUnit([
      "#1=IFCCONVERSIONBASEDUNIT(#2,.VOLUMEUNIT.,'CASK',#3);",
      '#2=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);',
      '#3=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(1.),#100);',
      '#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      ...levels,
    ]);
    expect(unit).toEqual({ scale: NaN, name: 'CASK' });
  });

  it('reach a unit used twice, which is no circle', async () => {
    const unit = await volumeUnit([
      "#1=IFCCONVERSIONBASEDUNIT(#2,.VOLUMEUNIT.,'CASK',#3);",
      '#2=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);',
      '#3=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(2.),#4);',
      `#4=IFCDERIVEDUNIT((${refs(10, 3)}),.USERDEFINED.,'cask');`,
      '#5=IFCSIUNIT(*,.LENGTHUNIT.,.DECI.,.METRE.);',
      ...elements(10, 3, 5),
    ]);
    expect(unit?.scale).toBeCloseTo(0.002, 12);
  });
});

describe('normalize and a later model of several projects', () => {
  const millimetres = '#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);';
  const wall = "#3=IFCWALL('w000000000000000000000',$,'W',$,$,$,$,$,$);";
  const merge = async (later: string[]) => new MergedExporter([
    { id: 'a', name: 'a', dataStore: await parse(['#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', ...project(20, '#1')]) },
    { id: 'b', name: 'b', dataStore: await parse(later) },
  ]).export({ schema: 'IFC4', unitReconciliation: 'normalize' });

  it('rescales it when its projects share their units', async () => {
    const { stats } = await merge([millimetres, wall, ...project(30, '#1'), ...project(40, '#1')]);
    expect([stats.normalizedModelCount, stats.federatedModelCount]).toEqual([1, 0]);
  });

  it('rescales it when a project declares none', async () => {
    const { stats } = await merge([millimetres, wall, ...project(30, '#1'), "#41=IFCPROJECT('4000000000000000000000',$,'P',$,$,$,$,$,$);"]);
    expect([stats.normalizedModelCount, stats.federatedModelCount]).toEqual([1, 0]);
  });
});
