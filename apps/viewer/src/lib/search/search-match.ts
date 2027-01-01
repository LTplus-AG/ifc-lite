/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one match rule both search tiers apply, so a search returns the same rows
 * before the tier-1 index exists (Tier-0 scan) and after (tier-1 query).
 *
 * Per model:
 * 1. A row is a candidate when a query token occurs in one of its tokens (name,
 *    type, description, object type), or is an everyday word for its class
 *    (class-words.ts); `hits` counts such query tokens.
 * 2. A candidate scores by the substring ladder (`substringMatch`), else
 *    TOKEN_MATCH when every query token hit.
 * 3. Only when the model has no candidate at all, and the needle is shorter
 *    than 3 characters or contains a separator, every row is swept by the
 *    substring ladder.
 * An exact GlobalId match (GUID_EXACT) outranks all of it; each tier looks it
 * up in its own structure.
 *
 * Tier-1 finds candidates through its token postings, Tier-0 by scanning rows
 * with `rowTokenHits`; both then resolve through `resolveModelMatches`.
 */

import type { MatchField, SearchResult } from './tier0-scan.js';
import { tokenizeSearchText } from './search-tokens.js';
import { classesForWord } from './class-words.js';

export const SCORE = {
  GUID_EXACT: 1000,
  NAME_EXACT: 500,
  NAME_PREFIX: 100,
  TYPE_EXACT: 80,
  TOKEN_MATCH: 70,
  TYPE_PREFIX: 60,
  NAME_SUBSTR: 40,
  TYPE_SUBSTR: 30,
  OBJECTTYPE_SUBSTR: 20,
  DESCRIPTION_SUBSTR: 10,
} as const;

/** A row's searchable text, lower-cased. */
export interface SearchRowText {
  nameLower: string;
  typeNameLower: string;
  descriptionLower: string;
  objectTypeLower: string;
}

export interface SearchQuery {
  needle: string;
  tokens: readonly string[];
  /** The classes the whole query is an everyday word for. */
  classes: ReadonlyMap<string, boolean>;
  /** The same per token. */
  tokenClasses: readonly ReadonlyMap<string, boolean>[];
  /** Whether a model with no candidate is swept by substring (rule 3). */
  sweep: boolean;
}

export interface RowMatch {
  score: number;
  matchField: MatchField;
}

/** `trimmed` is the query without surrounding whitespace. */
export function prepareSearchQuery(trimmed: string): SearchQuery {
  const needle = trimmed.toLowerCase();
  const tokens = tokenizeSearchText(trimmed);
  return {
    needle, tokens, classes: classesForWord(needle), tokenClasses: tokens.map(classesForWord),
    sweep: needle.length < 3 || /[\s\-_./:]/.test(needle),
  };
}

/** The class as people say it: "stair" for `ifcstair`. */
const bareType = (typeNameLower: string) => (typeNameLower.startsWith('ifc') ? typeNameLower.slice(3) : typeNameLower);

/** The substring ladder; a later field wins only with a strictly higher score. */
export function substringMatch(row: SearchRowText, { needle, classes }: SearchQuery): RowMatch | null {
  let best: RowMatch | null = null;
  const bump = (score: number, matchField: MatchField) => { if (!best || best.score < score) best = { score, matchField }; };
  if (row.nameLower) {
    if (row.nameLower === needle) bump(SCORE.NAME_EXACT, 'name');
    else if (row.nameLower.startsWith(needle)) bump(SCORE.NAME_PREFIX, 'name');
    else if (row.nameLower.includes(needle)) bump(SCORE.NAME_SUBSTR, 'name');
  }
  const bare = bareType(row.typeNameLower);
  const word = classes.get(row.typeNameLower);
  if (row.typeNameLower === needle || bare === needle || word === true) bump(SCORE.TYPE_EXACT, 'type');
  else if (row.typeNameLower.startsWith(needle) || bare.startsWith(needle) || word === false) bump(SCORE.TYPE_PREFIX, 'type');
  else if (row.typeNameLower.includes(needle)) bump(SCORE.TYPE_SUBSTR, 'type');
  if (row.objectTypeLower && row.objectTypeLower.includes(needle)) bump(SCORE.OBJECTTYPE_SUBSTR, 'objectType');
  if (row.descriptionLower && row.descriptionLower.includes(needle)) bump(SCORE.DESCRIPTION_SUBSTR, 'description');
  return best;
}

/**
 * How many query tokens hit the row (rule 1). A token that occurs in no field
 * is rejected without tokenizing the row; one-letter words are no tokens, so a
 * field can contain a letter that none of its tokens does.
 */
export function rowTokenHits(row: SearchRowText, { tokens, tokenClasses }: SearchQuery): number {
  let hits = 0;
  let rowTokens: string[] | null = null;
  for (const [i, qt] of tokens.entries()) {
    if (tokenClasses[i].has(row.typeNameLower)) { hits++; continue; }
    if (!row.nameLower.includes(qt) && !row.typeNameLower.includes(qt) && !row.descriptionLower.includes(qt) && !row.objectTypeLower.includes(qt)) continue;
    rowTokens ??= [...tokenizeSearchText(row.nameLower), ...tokenizeSearchText(row.typeNameLower),
      ...tokenizeSearchText(row.descriptionLower), ...tokenizeSearchText(row.objectTypeLower)];
    if (rowTokens.some((t) => t.includes(qt))) hits++;
  }
  return hits;
}

/**
 * One model's matches (rules 1-3). `candidates` maps each candidate row to its
 * hit count. `sweepMatches` yields `substringMatch` for every row; it is only
 * consumed when the model has no candidate and the query allows a sweep.
 */
export function resolveModelMatches<R>(
  candidates: ReadonlyMap<R, number>,
  sweepMatches: () => Iterable<[R, RowMatch]>,
  text: (row: R) => SearchRowText,
  query: SearchQuery,
): Map<R, RowMatch> {
  const out = new Map<R, RowMatch>();
  for (const [row, hits] of candidates) {
    const match = substringMatch(text(row), query)
      ?? (query.tokens.length > 0 && hits === query.tokens.length ? { score: SCORE.TOKEN_MATCH, matchField: 'name' as MatchField } : null);
    if (match) out.set(row, match);
  }
  if (candidates.size === 0 && query.sweep) for (const [row, match] of sweepMatches()) out.set(row, match);
  return out;
}

/** `sweepMatches` over `rows` by the substring ladder. */
export function* substringMatches<R>(rows: Iterable<R>, text: (row: R) => SearchRowText, query: SearchQuery): Iterable<[R, RowMatch]> {
  for (const row of rows) {
    const match = substringMatch(text(row), query);
    if (match) yield [row, match];
  }
}

/** What describes parts rather than being one: types, property sets, relationships. By name: the schema tables are not loaded at start-up. */
const DEFINITION = /^ifc(rel|property)|(type|style|properties|quantity)$/i;

/**
 * The order every search list shows, without repeats: a GlobalId's own row,
 * parts of the building, then definitions ("Tür" lists the doors before the
 * property sets named after one); each by score, then model and id.
 */
export function orderSearchResults(results: readonly SearchResult[], limit: number): SearchResult[] {
  const ofType = new Map<string, number>(); // a broad word matches a million rows of a few classes
  const rank = (r: SearchResult) => {
    if (r.score >= SCORE.GUID_EXACT) return 2;
    let known = ofType.get(r.typeName);
    if (known === undefined) ofType.set(r.typeName, (known = DEFINITION.test(r.typeName) ? 0 : 1));
    return known;
  };
  const sorted = [...results].sort((a, b) => rank(b) - rank(a) || b.score - a.score
    || (a.modelId === b.modelId ? a.expressId - b.expressId : a.modelId < b.modelId ? -1 : 1));
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of sorted) {
    const key = `${r.modelId}:${r.expressId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}
