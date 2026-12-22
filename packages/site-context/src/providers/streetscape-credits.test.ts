/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import type { ContextBounds } from '../catalog/types.js';
import { streetscapeCredits } from './streetscape-credits.js';

const PARIS: ContextBounds = [652380, 6861450, 652890, 6861930];

it('credits the fallback host, its tile schema and the data, each with a link of its own', () => {
  expect(streetscapeCredits('osm', PARIS).map(({ text, termsUrl }) => [text, termsUrl])).toEqual([
    ['OpenFreeMap', 'https://openfreemap.org/tos/'],
    ['© OpenMapTiles', 'https://openmaptiles.org/'],
    ['Data © OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright'],
  ]);
});

it('marks the city data that must be shown as modified', () => {
  for (const provider of ['vienna', 'helsinki'] as const) {
    const credits = streetscapeCredits(provider, PARIS);
    expect(credits).not.toHaveLength(0);
    for (const credit of credits) expect(credit.text).toMatch(/ \(modified\)$/);
  }
});

it('gives every service a linked credit, unique within one plan', () => {
  const credits = (['bag', 'bgt', 'helsinki', 'france', 'berlin', 'vienna', 'osm'] as const)
    .flatMap(provider => streetscapeCredits(provider, PARIS));
  expect(new Set(credits.map(credit => credit.datasetId)).size).toBe(credits.length);
  for (const { text, licence, termsUrl } of credits) {
    expect(text && licence).toBeTruthy();
    expect(termsUrl).toMatch(/^https:/);
  }
});
