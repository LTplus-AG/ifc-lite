/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { IfcParser } from './ifc-parser.js';
import { resolveLengthUnit } from './unit-extractor.js';

// #15458. Native processing draws or refuses the same cubes in rust/processing/tests/length_chain_15458.rs.
const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../../../rust/core/tests/fixtures/${name}`, import.meta.url), 'utf8'));
const { cube } = fixture<{ cube: string[] }>('offset_length_15457.json');
const { followed, refused } =
  fixture<{ followed: Record<string, { unit: string; metres: number }>; refused: Record<string, string> }>('length_chain_15458.json');

async function parseCube(unit: string) {
  const source = new TextEncoder().encode(cube.join('\n').replace('{unit}', () => unit));
  const reports: string[] = [];
  const store = await new IfcParser().parseColumnar(source.buffer, {
    disableWorkerScan: true, onDiagnostic: message => reports.push(message),
  });
  return { store, length: resolveLengthUnit(source, store.entityIndex, 1), reports: reports.filter(line => line.startsWith('units: ')) };
}

it.each(Object.entries(followed))('reads %s in metres (#15458)', async (_, { unit, metres }) => {
  const { store, length, reports } = await parseCube(unit);
  expect(length).toEqual({ source: 'declared', scale: store.lengthUnitScale });
  expect(length.scale / metres).toBeCloseTo(1, 12);
  expect([store.lengthUnitSource, reports]).toEqual(['declared', []]);
});

it.each(Object.entries(refused))('refuses a length unit given in %s, and reports it (#15458)', async (_, unit) => {
  const { store, length, reports } = await parseCube(unit);
  expect(length).toMatchObject({ scale: 1, source: 'default', unusableFactor: true });
  expect([store.lengthUnitScale, store.lengthUnitSource]).toEqual([1, 'default']);
  expect(reports).toEqual([expect.stringContaining('cannot be followed to metres')]);
});
