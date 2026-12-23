/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  loadEpsgIndexDatasetVersion,
  lookupEpsgByCode,
  searchEpsgIndex,
} from './epsg-index.js';

describe('EPSG index', () => {
  it('loads dataset metadata', async () => {
    await expect(loadEpsgIndexDatasetVersion()).resolves.toBe('12.054');
  });

  it('looks up CRS by exact code', async () => {
    const entry = await lookupEpsgByCode(2056);
    expect(entry).toBeDefined();
    expect(entry?.code).toBe('2056');
    expect(entry?.name).toContain('LV95');
    expect(entry?.kind).toBe('Projected');
  });

  it('supports numeric prefix lookup across the full index', async () => {
    const entries = await lookupEpsgByCode('205', { prefix: true, limit: 10 });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some(entry => entry.code === '2056')).toBe(true);
  });

  it('finds common text queries locally', async () => {
    const results = await searchEpsgIndex('web mercator');
    expect(results.some(result => result.code === '3857')).toBe(true);
  });

  it('matches multi-token location queries', async () => {
    const results = await searchEpsgIndex('new york long island');
    expect(results.some(result => result.code === '2263')).toBe(true);
  });

  it('returns nothing for a word the index does not know', async () => {
    await expect(searchEpsgIndex('xyzzy')).resolves.toEqual([]);
  });

  it('returns only entries that contain a word of the query', async () => {
    const results = await searchEpsgIndex('lv95');
    expect(results.map(result => result.code)).toContain('2056');
    expect(results.filter(result => !result.searchText.includes('lv95'))).toEqual([]);
  });

  it.each(['EPSG:2056', 'epsg 2056', 'epsg: 2056'])('finds the code in "%s" first', async query => {
    const [first] = await searchEpsgIndex(query);
    expect(first?.code).toBe('2056');
  });

  it.each([
    ['Switzerland', '2056'],
    ['netherlands', '28992'],
    ['France', '2154'],
    ['Austria', '3416'],
    ['New Zealand', '2193'],
    ['United Kingdom', '27700'],
  ])('lists a projected system for the whole of %s among the first', async (country, code) => {
    const results = await searchEpsgIndex(country, { limit: 5 });
    expect(results.map(result => result.code)).toContain(code);
  });

  it.each([
    ['united kingdom', /^UK\b/],
    ['United States', /^USA\b/],
  ])('lists only systems of the country first for "%s"', async (country, area) => {
    const results = await searchEpsgIndex(country, { limit: 10 });
    expect(results).toHaveLength(10);
    expect(results.filter(result => !area.test(result.area))).toEqual([]);
  });

  it('finds a country whose name contains "and"', async () => {
    const [first] = await searchEpsgIndex('Bosnia and Herzegovina');
    expect(first?.code).toBe('10329');
  });

  it('does not take a county for a country', async () => {
    const [first] = await searchEpsgIndex('switzerland');
    expect(first?.area).toContain('Liechtenstein and Switzerland');
  });
});
