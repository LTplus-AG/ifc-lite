/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `git-diff` lists a property as changed when its value in SI changed, read in the property's own `Unit`. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDiff } from '@ifc-lite/diff';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UNIT_SCALE_COMBINED_METRE_MODEL, UNIT_SCALE_COMBINED_UNKNOWN_MODEL, UNIT_SCALE_METRE_MODEL } from '../commands/diff-unit-scale-fixtures.js';
import { formatGitDiffReport, runGitDiff } from './index.js';

let dir = '';
beforeAll(async () => {
  await initDiff();
  dir = await mkdtemp(join(tmpdir(), 'ifc-lite-git-diff-unit-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** The metre model with `value` in `unit`. The wall is renamed too, so that it is listed in any case. */
async function changes(from: [value: string, unit: string], to: [value: string, unit: string]) {
  const file = async (name: string, [value, unit]: [string, string]) => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, UNIT_SCALE_METRE_MODEL
      .replace('#40=', `#32= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#33= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#34= IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#35= IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);
#135= IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#36= IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#31);
#37= IFCCONVERSIONBASEDUNIT(#135,.LENGTHUNIT.,'FOOT',#36);
#38= IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#31);
#39= IFCCONVERSIONBASEDUNIT(#135,.LENGTHUNIT.,'FOOT',#38);
#40=`)
      .replace("'Wall A'", `'Wall ${name}'`)
      .replace('IFCLENGTHMEASURE(2.5),$', `${value},${unit}`));
    return path;
  };
  const result = await runGitDiff({ oldPath: await file('old', from), newPath: await file('new', to), displayPath: 'model.ifc' });
  expect(result.modified).toHaveLength(1);
  return result.modified[0].properties.map(({ kind, from: before, to: after }) => ({ kind, before, after }));
}

const length = (value: string) => `IFCLENGTHMEASURE(${value})`, temperature = (value: string) => `IFCTHERMODYNAMICTEMPERATUREMEASURE(${value})`;

it('does not list one value in two units', async () => {
  expect(await changes([length('2.5'), '$'], [length('2500.'), '#32'])).toEqual([]);
  expect(await changes(['IFCREAL(2.5)', '#31'], ['IFCREAL(2500.)', '#32'])).toEqual([]);
  expect(await changes([temperature('20.'), '#33'], [temperature('293.15'), '#34'])).toEqual([]);
});

it('lists a changed value as the file has it, with the units where they differ', async () => {
  expect(await changes([length('2.5'), '$'], [length('2.5'), '#32'])).toEqual([{ kind: 'changed', before: '2.5 m', after: '2.5 mm' }]);
  expect(await changes([temperature('20.'), '#33'], [temperature('20.'), '#34'])).toEqual([{ kind: 'changed', before: '20 °C', after: '20 K' }]);
  expect(await changes([length('2500.'), '#32'], [length('3000.'), '#32'])).toEqual([{ kind: 'changed', before: '2500', after: '3000' }]);
});

it('shows the unit when a plain number becomes a length, and the other way round', async () => {
  expect(await changes(['IFCREAL(2.)', '$'], [length('2.'), '$'])).toEqual([{ kind: 'changed', before: '2', after: '2 m' }]);
  expect(await changes([length('2.'), '$'], ['IFCREAL(2.)', '$'])).toEqual([{ kind: 'changed', before: '2 m', after: '2' }]);
});

it('shows small values that differ with all their digits', async () => {
  expect(await changes([length('0.00001'), '#35'], [length('0.00002'), '#35'])).toEqual([{ kind: 'changed', before: '0.00001', after: '0.00002' }]);
  expect(await changes([length('-0.00001'), '#35'], [length('0.'), '#35'])).toEqual([{ kind: 'changed', before: '-0.00001', after: '0' }]);
  expect(await changes([length('-0.'), '$'], [length('5.'), '$'])).toEqual([{ kind: 'changed', before: '0', after: '5' }]);
  expect(await changes([length('3.5'), '$'], [length('3.5000001'), '$'])).toEqual([]);
});

it('takes a number without a unit below 1e-15 as 0, but not a small one or a tiny one in a measure', async () => {
  const permeability = (value: string) => `IFCVAPORPERMEABILITYMEASURE(${value})`;
  expect(await changes(['IFCREAL(-1.E-17)', '$'], ['IFCREAL(0.)', '$'])).toEqual([]);
  expect(await changes(['IFCREAL(0.000012)', '$'], ['IFCREAL(0.)', '$'])).toEqual([{ kind: 'changed', before: '0.000012', after: '0' }]);
  expect(await changes(['IFCREAL(2.E-10)', '$'], ['IFCREAL(0.)', '$'])).toEqual([{ kind: 'changed', before: '2e-10', after: '0' }]);
  expect(await changes([permeability('1.E-16'), '$'], [permeability('0.'), '$'])).toEqual([{ kind: 'changed', before: '1e-16', after: '0' }]);
});

it('shows a number whose unit cannot be read with a question mark', async () => {
  expect(await changes([length('2.5'), '#999'], [length('2.5'), '$'])).toEqual([{ kind: 'changed', before: '2.5 ?', after: '2.5 m' }]);
});

it('lists a small quantity that changed, and takes 1e-7 m as 0', async () => {
  const file = async (name: string, value: string) => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, UNIT_SCALE_COMBINED_METRE_MODEL.replace("'Wall A'", `'Wall ${name}'`).replace("'Length',$,$,4.0", `'Length',$,$,${value}`));
    return path;
  };
  const quantities = async (from: string, to: string) => {
    const result = await runGitDiff({ oldPath: await file('old', from), newPath: await file('new', to), displayPath: 'model.ifc' });
    expect(result.modified).toHaveLength(1);
    return result.modified[0].quantities.map(({ kind, from: before, to: after }) => ({ kind, before, after }));
  };
  expect(await quantities('0.00001', '0.00002')).toEqual([{ kind: 'changed', before: 1e-5, after: 2e-5 }]);
  expect(await quantities('0.', '1.E-7')).toEqual([]);
});

it.each([
  ['a missing value and an empty text', '$', "IFCLABEL('')", '(no value)', '(empty text) (IFCLABEL)'],
  ['an empty text and an unknown one', "IFCLABEL('')", 'IFCLOGICAL(.U.)', '(empty text) (IFCLABEL)', '(unknown)'],
  ["true and the text 'true'", 'IFCBOOLEAN(.T.)', "IFCLABEL('true')", 'true (IFCBOOLEAN)', 'true (IFCLABEL)'],
  ["the text '2' and the integer 2", "IFCLABEL('2')", 'IFCINTEGER(2)', '2 (IFCLABEL)', '2 (IFCINTEGER)'],
  ["the text '2' and the real 2", "IFCLABEL('2')", 'IFCREAL(2.)', '2 (IFCLABEL)', '2 (IFCREAL)'],
])('tells %s apart', async (_, from, to, before, after) => {
  expect(await changes([from, '$'], [to, '$'])).toEqual([{ kind: 'changed', before, after }]);
});

it('shows the value in SI when two units have one name and two sizes', async () => {
  expect(await changes([length('10.'), '#37'], [length('10.'), '#39']))
    .toEqual([{ kind: 'changed', before: '10 ft (SI: 3.048)', after: '10 ft (SI: 3)' }]);
});

it('shows a quantity whose unit cannot be read, and lists it only when it changed', async () => {
  const file = async (name: string, value: string, model = UNIT_SCALE_COMBINED_UNKNOWN_MODEL) => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, model.replace("'Wall A'", `'Wall ${name}'`).replace("'Length',$,$,4.0", `'Length',$,$,${value}`));
    return path;
  };
  const oldPath = await file('old', '4.0');
  const compare = async (newPath: string) => {
    const result = await runGitDiff({ oldPath, newPath, displayPath: 'model.ifc' });
    expect(result.modified).toHaveLength(1);
    return { rows: JSON.parse(JSON.stringify(result.modified[0].quantities)), report: formatGitDiffReport(result) };
  };
  const changed = await compare(await file('changed', '7.0'));
  expect(changed.rows).toEqual([expect.objectContaining({ kind: 'changed', from: null, to: null, fromText: expect.stringMatching(/^4 \?/), toText: expect.stringMatching(/^7 \?/) })]);
  expect(changed.report).toMatch(/qty \S+\.Length: 4 \?.* -> 7 \?/);
  expect((await compare(await file('same', '4.0'))).rows).toEqual([]);
  const readable = await compare(await file('readable', '4.0', UNIT_SCALE_COMBINED_METRE_MODEL));
  expect(readable.rows).toEqual([expect.objectContaining({ from: null, fromText: expect.stringMatching(/^4 \?/), to: 4 })]);
  expect(readable.rows[0]).not.toHaveProperty('toText');
});

it('lists a change of either of two properties, and of two quantities, with one name', async () => {
  const file = async (name: string, [first, second]: string[], [length1, length2]: string[]) => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, UNIT_SCALE_COMBINED_METRE_MODEL
      .replace("'Wall A'", `'Wall ${name}'`)
      .replace(/IFCPROPERTYSINGLEVALUE\('Width',\$,IFCLENGTHMEASURE\(2\.5\),\$\);/, `IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('${first}'),$);\n#501= IFCPROPERTYSINGLEVALUE('Width',$,IFCLABEL('${second}'),$);`)
      .replace(/(IFCPROPERTYSET\([^#]*\(#\d+)/, '$1,#501')
      .replace("'Length',$,$,4.0);", `'Length',$,$,${length1});\n#502= IFCQUANTITYLENGTH('Length',$,$,${length2});`)
      .replace(/(IFCELEMENTQUANTITY\([^#]*\(#\d+)/, '$1,#502'));
    return path;
  };
  const rows = async (newProps: string[], newLengths: string[]) => {
    const oldPath = await file('old', ['a', 'b'], ['1.', '2.']), newPath = await file('new', newProps, newLengths);
    const [wall] = (await runGitDiff({ oldPath, newPath, displayPath: 'model.ifc' })).modified;
    return [...wall.properties, ...wall.quantities].map(({ kind, from, to }) => [kind, from, to]);
  };
  expect(await rows(['c', 'b'], ['3.', '2.'])).toEqual([['changed', 'a', 'c'], ['changed', 1, 3]]);
  expect(await rows(['b', 'a'], ['2.', '1.'])).toEqual([]);
});

it('says that a range became a single value', async () => {
  const file = async (name: string, property: string) => {
    const path = join(dir, `${name}.ifc`);
    await writeFile(path, UNIT_SCALE_METRE_MODEL.replace("IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(2.5),$)", property));
    return path;
  };
  const oldPath = await file('range', "IFCPROPERTYBOUNDEDVALUE('Width',$,IFCREAL(20.),$,$,$)"), newPath = await file('single', "IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(20.),$)");
  const [wall] = (await runGitDiff({ oldPath, newPath, displayPath: 'model.ifc' })).modified;
  expect(wall.properties).toEqual([expect.objectContaining({ kind: 'changed', from: '20 (range)', to: '20' })]);
});
