/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';
import { IfcParser } from './ifc-parser.js';
import { resolveLengthUnit } from './unit-extractor.js';

// #15457. Native processing measures the same cubes from their meshes.
const file = new URL('../../../rust/core/tests/fixtures/offset_length_15457.json', import.meta.url);
const fixture: { cube: string[]; yards: Record<string, string>; refused: Record<string, string> } =
  JSON.parse(readFileSync(file, 'utf8'));

async function parseCube(unit: string) {
  const step = fixture.cube.join('\n').replace('{unit}', () => unit);
  const source = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(source.buffer, { disableWorkerScan: true });
  const reports: string[] = [];
  const length = resolveLengthUnit(source, store.entityIndex, 1, message => reports.push(message));
  return { store, length, reports, extractor: new EntityExtractor(source) };
}

it.each(Object.entries(fixture.yards))('measures all three cube edges in metres for %s (#15457)', async (_, unit) => {
  const { store, length, reports, extractor } = await parseCube(unit);
  const attrs = (id: number) => extractor.extractEntity(store.entityIndex.byId.get(id)!)!.attributes;
  const profile = attrs(44);
  for (const edge of [profile[3], profile[4], attrs(43)[3]]) {
    expect(typeof edge).toBe('number');
    expect(Number(edge) * store.lengthUnitScale!).toBeCloseTo(0.9144, 12);
  }
  expect(store.lengthUnitSource).toBe('declared');
  expect(length).toEqual({ source: 'declared', scale: store.lengthUnitScale });
  expect(reports).toEqual([]);
});

it.each(Object.entries(fixture.refused))('reports an unusable length for %s (#15457)', async (_, unit) => {
  const { length, reports } = await parseCube(unit);
  expect(length).toMatchObject({ source: 'default', unusableFactor: true });
  expect(reports).toHaveLength(1);
  expect(reports[0]).not.toContain('No LENGTHUNIT');
});
