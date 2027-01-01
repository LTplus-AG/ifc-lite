/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `git-diff` lists a property as changed when its value in SI changed, read in the property's own `Unit`. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDiff } from '@ifc-lite/diff';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UNIT_SCALE_COMBINED_METRE_MODEL, UNIT_SCALE_METRE_MODEL } from '../commands/diff-unit-scale-fixtures.js';
import { runGitDiff } from './index.js';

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
