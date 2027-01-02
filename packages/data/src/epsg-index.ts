/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type {
  EpsgIndexEntry,
  LookupEpsgByCodeOptions,
  SearchEpsgIndexOptions,
} from './epsg-types.js';

let epsgIndexPromise: Promise<readonly EpsgIndexEntry[]> | null = null;
let epsgByCodePromise: Promise<ReadonlyMap<string, EpsgIndexEntry>> | null = null;
let epsgDatasetVersionPromise: Promise<string> | null = null;

function normalizeQuery(query: string): string {
  // The index holds bare codes, so "EPSG:2056" has to search for "2056".
  return query.trim().toLowerCase().replace(/^epsg[\s:]*(?=\d+$)/, '');
}

function normalizeLimit(limit: number | undefined, fallback = 25): number {
  const numericLimit = typeof limit === 'number' ? limit : Number(limit);
  if (!Number.isFinite(numericLimit)) return fallback;
  return Math.max(1, Math.floor(numericLimit));
}

const REGION = /^(africa|arctic|asia|caribbean|central america|europe|latin america|north america|oceania|south america|world)$/;
/** EPSG shortens these two in the area of use. */
const COUNTRY_SHORT: ReadonlyMap<string, string> = new Map([
  ['united kingdom', 'uk'],
  ['great britain', 'uk'],
  ['united states', 'usa'],
  ['united states of america', 'usa'],
]);

/** Split the same way for both sides, so a name that contains "and" (Bosnia and Herzegovina) still matches whole. */
function countryList(text: string): string {
  return `|${text.split(/[,;()]|\band\b/).map(name => name.trim()).join('|')}|`;
}

/**
 * How well the area of use answers a country name. EPSG writes it as "Netherlands",
 * "Europe - Liechtenstein and Switzerland" or "USA - Indiana - Switzerland": the
 * country comes first, after an optional region. Deeper parts are not countries.
 */
function scoreCountry(entry: EpsgIndexEntry, query: string): number {
  const parts = entry.area.toLowerCase().split(' - ');
  if (parts.length > 1 && REGION.test(parts[0])) parts.shift();
  if (!countryList(parts[0]).includes(countryList(COUNTRY_SHORT.get(query) ?? query))) return 0;
  // A system to draw in, for the whole country, is the likely intent. Both outweigh the country in the name.
  const whole = parts.length === 1 || /^(onshore$|britain and ukcs\b)/.test(parts[1]);
  return 400 + (entry.kind === 'Projected' ? 250 : 0) + (whole ? 250 : 0);
}

function scoreEntry(entry: EpsgIndexEntry, query: string): number {
  if (!query) return 0;

  let score = 0;

  if (entry.code === query) score += 1000;
  else if (entry.code.startsWith(query)) score += 700;

  const name = entry.name.toLowerCase();
  const tokens = query.split(/\s+/).filter(Boolean);
  const tokenMatches = tokens.filter(token => entry.searchText.includes(token)).length;
  if (name === query) score += 500;
  else if (name.startsWith(query)) score += 350;
  else if (name.includes(query)) score += 200;

  for (const alias of entry.aliases) {
    const aliasLower = alias.toLowerCase();
    if (aliasLower === query) score += 250;
    else if (aliasLower.startsWith(query)) score += 175;
    else if (aliasLower.includes(query)) score += 100;
  }

  score += scoreCountry(entry, query);
  if (entry.searchText.includes(query)) score += 50;
  if (tokens.length > 1 && tokenMatches === tokens.length) score += 120;
  else score += tokenMatches * 20;
  // Only orders real matches: on its own it would make every current entry a result.
  if (score > 0 && !entry.deprecated) score += 10;

  return score;
}

export async function loadEpsgIndex(): Promise<readonly EpsgIndexEntry[]> {
  if (!epsgIndexPromise) {
    epsgIndexPromise = import('./generated/epsg-index.generated.js').then(
      module => module.EPSG_INDEX,
    ).catch(error => {
      epsgIndexPromise = null;
      throw error;
    });
  }
  return epsgIndexPromise;
}

export async function loadEpsgIndexDatasetVersion(): Promise<string> {
  if (!epsgDatasetVersionPromise) {
    epsgDatasetVersionPromise = import('./generated/epsg-index.generated.js').then(
      module => module.EPSG_INDEX_DATASET_VERSION,
    ).catch(error => {
      epsgDatasetVersionPromise = null;
      throw error;
    });
  }
  return epsgDatasetVersionPromise;
}

export async function loadEpsgIndexByCode(): Promise<ReadonlyMap<string, EpsgIndexEntry>> {
  if (!epsgByCodePromise) {
    epsgByCodePromise = loadEpsgIndex().then(entries =>
      new Map(entries.map(entry => [entry.code, entry])),
    ).catch(error => {
      epsgByCodePromise = null;
      throw error;
    });
  }
  return epsgByCodePromise;
}

export async function lookupEpsgByCode(code: string | number): Promise<EpsgIndexEntry | undefined>;
export async function lookupEpsgByCode(
  code: string | number,
  options: LookupEpsgByCodeOptions & { prefix: true },
): Promise<EpsgIndexEntry[]>;
export async function lookupEpsgByCode(
  code: string | number,
  options: LookupEpsgByCodeOptions = {},
): Promise<EpsgIndexEntry | EpsgIndexEntry[] | undefined> {
  const key = String(code).trim();
  if (!key) return undefined;

  if (options.prefix) {
    const limit = normalizeLimit(options.limit, 25);
    const includeDeprecated = options.includeDeprecated ?? false;
    const entries = await loadEpsgIndex();
    return entries
      .filter(entry => entry.code.startsWith(key))
      .filter(entry => includeDeprecated || !entry.deprecated)
      .sort((left, right) => Number(left.code) - Number(right.code))
      .slice(0, limit);
  }

  const byCode = await loadEpsgIndexByCode();
  return byCode.get(key);
}

/**
 * Look up a proj4 definition string by EPSG code.
 * Returns the proj4 string from the bundled index, or undefined if not found.
 */
export async function lookupProj4(code: string | number): Promise<string | undefined> {
  const entry = await lookupEpsgByCode(String(code).trim());
  return entry?.proj4;
}

export async function searchEpsgIndex(
  query: string,
  options: SearchEpsgIndexOptions = {},
): Promise<EpsgIndexEntry[]> {
  const normalized = normalizeQuery(query);
  if (!normalized) return [];

  const limit = normalizeLimit(options.limit, 25);
  const includeDeprecated = options.includeDeprecated ?? false;
  const entries = await loadEpsgIndex();

  return entries
    .filter(entry => includeDeprecated || !entry.deprecated)
    .map(entry => ({ entry, score: scoreEntry(entry, normalized) }))
    .filter(result => result.score > 0)
    .sort((left, right) => right.score - left.score || Number(left.entry.code) - Number(right.entry.code))
    .slice(0, limit)
    .map(result => result.entry);
}
