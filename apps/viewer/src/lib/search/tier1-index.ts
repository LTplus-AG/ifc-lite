/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tier-1 search index — a per-model inverted token index built AFTER
 * the IFC load completes (triggered by useSearchIndex once the store
 * is present). Zero work on the load hot path; the build itself yields
 * to the event loop every `chunkSize` rows (`yieldToEventLoop`) so a
 * 4M-entity index never blocks input.
 *
 * Tier-1 replaces the Tier-0 linear scan transparently for any model
 * that has finished indexing. Models still being indexed (or models
 * that lost their index) fall back to Tier-0 without any caller
 * awareness — see `SearchInline`.
 *
 * Indexed fields (all already materialised in EntityTable by the
 * parser — no on-demand extraction is ever triggered):
 *   - name, globalId, description, objectType, IFC type name
 *
 * Tokenisation splits on whitespace AND the punctuation common in IFC
 * names (`-`, `_`, `.`, `/`, `:`) so "Wall-EXT-001" and "Pset_WallCommon"
 * break into useful tokens.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { yieldToEventLoop } from '@ifc-lite/data';
import type { MatchField, ScanOptions, SearchResult } from './tier0-scan.js';
import { tokenizeSearchText } from './search-tokens.js';
import { SCORE, orderSearchResults, prepareSearchQuery, resolveModelMatches, substringMatches, type SearchQuery } from './search-match.js';

export interface Tier1IndexEntry {
  /** Row index in the original EntityTable. */
  rowIndex: number;
  expressId: number;
  typeEnum: number;
  /** IFC type name resolved once at build time (e.g. "IfcWall"). */
  typeName: string;
  typeNameLower: string;
  name: string;
  nameLower: string;
  globalId: string;
  description: string;
  descriptionLower: string;
  objectType: string;
  objectTypeLower: string;
}

export interface Tier1Index {
  modelId: string;
  /** Sparse — populated rows only (same empty-row filter as Tier-0). */
  entries: Tier1IndexEntry[];
  /** token → indexes into `entries`; values are Uint32Arrays to avoid GC churn. */
  tokenIndex: Map<string, Uint32Array>;
  /** Every distinct token, one per line (the first line is empty): one native text search finds a word's middle among millions. */
  tokenText: string;
  /** GlobalId exact lookup → index into `entries`. Case-sensitive (IFC GUIDs are). */
  globalIdMap: Map<string, number>;
  /** Total entity count in the source store (for diagnostics, not query). */
  sourceEntityCount: number;
  /** Wall-clock build duration in ms. */
  buildTimeMs: number;
}

export interface BuildTier1IndexOptions {
  /** Rows per yield point. Default 20_000 — ~3 yields for a 147K model, ~220 for 4.4M. */
  chunkSize?: number;
  /** Abort the build early (e.g. model was removed or replaced). */
  signal?: AbortSignal;
  /** Optional progress callback — called after each chunk. Cheap observer only. */
  onProgress?: (done: number, total: number) => void;
}

const DEFAULT_CHUNK_SIZE = 20_000;

// Same scoring ladder as Tier-0 so result ordering between the two tiers
// stays comparable while a multi-model search straddles both paths.
// Scores and the match rule are shared with Tier-0 (search-match.ts).

const tokenize = tokenizeSearchText;

/**
 * Build a Tier-1 index over one model. Runs on the main thread but yields
 * between chunks so input latency stays below ~16 ms per yield point.
 *
 * Must only be called AFTER `store` is fully populated (i.e. the model's
 * `ifcDataStore` is non-null in the viewer store). Calling during the load
 * phase is a bug — the caller should gate on the model-ready event.
 */
export async function buildTier1Index(
  modelId: string,
  store: IfcDataStore,
  options: BuildTier1IndexOptions = {},
): Promise<Tier1Index> {
  const start = performance.now();
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const signal = options.signal;
  const onProgress = options.onProgress;

  const table = store.entities;
  const strings = store.strings;
  const count = table.count;

  const expressIdCol = table.expressId;
  const typeEnumCol = table.typeEnum;
  const nameCol = table.name;
  const globalIdCol = table.globalId;
  const descriptionCol = table.description;
  const objectTypeCol = table.objectType;

  const entries: Tier1IndexEntry[] = [];
  // Build token postings as number[] arrays then freeze each to Uint32Array
  // at the end — avoids a growing Uint32Array copy per insertion.
  const pending = new Map<string, number[]>();
  const globalIdMap = new Map<string, number>();

  for (let start = 0; start < count; start += chunkSize) {
    if (signal?.aborted) {
      throw new DOMException('buildTier1Index aborted', 'AbortError');
    }
    const end = Math.min(start + chunkSize, count);
    for (let i = start; i < end; i++) {
      const nIdx = nameCol[i];
      const gIdx = globalIdCol[i];
      const dIdx = descriptionCol[i];
      const oIdx = objectTypeCol[i];
      // Same empty-row shortcut as Tier-0: rows with no searchable string
      // slot at all are skipped entirely.
      if (nIdx === 0 && gIdx === 0 && dIdx === 0 && oIdx === 0) continue;

      const expressId = expressIdCol[i];
      const name = nIdx !== 0 ? strings.get(nIdx) : '';
      const globalId = gIdx !== 0 ? strings.get(gIdx) : '';
      const description = dIdx !== 0 ? strings.get(dIdx) : '';
      const objectType = oIdx !== 0 ? strings.get(oIdx) : '';
      // getTypeName is undefined for untyped (CAT_SKIP / non-product) rows;
      // coerce to '' so the typeNameLower toLowerCase below can't crash (#1195).
      const typeName = table.getTypeName(expressId) ?? '';

      const entryIndex = entries.length;
      entries.push({
        rowIndex: i,
        expressId,
        typeEnum: typeEnumCol[i],
        typeName,
        typeNameLower: typeName.toLowerCase(),
        name,
        nameLower: name.toLowerCase(),
        globalId,
        description,
        descriptionLower: description.toLowerCase(),
        objectType,
        objectTypeLower: objectType.toLowerCase(),
      });

      if (globalId) globalIdMap.set(globalId, entryIndex);

      // Insert all tokens from name, type, description, objectType — NOT
      // globalId (GUIDs are opaque 22-char strings; token-matching them
      // just bloats the index).
      const seen = new Set<string>();
      const addTokens = (s: string) => {
        for (const t of tokenize(s)) {
          if (seen.has(t)) continue;
          seen.add(t);
          let list = pending.get(t);
          if (!list) {
            list = [];
            pending.set(t, list);
          }
          list.push(entryIndex);
        }
      };
      addTokens(name);
      addTokens(typeName);
      addTokens(description);
      addTokens(objectType);
    }

    onProgress?.(end, count);
    if (end < count) await yieldToEventLoop();
  }

  const tokenIndex = new Map<string, Uint32Array>();
  for (const [token, list] of pending) {
    tokenIndex.set(token, Uint32Array.from(list));
  }

  return {
    modelId,
    entries,
    tokenIndex,
    tokenText: `\n${Array.from(tokenIndex.keys()).join('\n')}\n`,
    globalIdMap,
    sourceEntityCount: count,
    buildTimeMs: performance.now() - start,
  };
}

interface ScoredCandidate {
  entryIndex: number;
  score: number;
  matchField: MatchField;
}

/**
 * Query one or more Tier-1 indexes. Results from all indexes are merged,
 * deduped, sorted by descending score, and capped at `limit`. The shape
 * matches `runTier0Scan` so `SearchInline` can concatenate Tier-0 and
 * Tier-1 result streams without a converter.
 */
export function queryTier1Indexes(
  indexes: Iterable<Tier1Index>,
  query: string,
  options: Pick<ScanOptions, 'limit' | 'skip'> = {},
): SearchResult[] {
  const trimmed = query.trim();
  if (trimmed.length < 1) return [];
  const limit = options.limit ?? 50;
  const prepared = prepareSearchQuery(trimmed);
  const looksLikeGuid = trimmed.length === 22 && /^[A-Za-z0-9_$]{22}$/.test(trimmed);

  const results: SearchResult[] = [];

  for (const index of indexes) {
    const scored = scoreOneIndex(index, trimmed, prepared, looksLikeGuid, options.skip);
    for (const c of scored) {
      const e = index.entries[c.entryIndex];
      results.push({
        modelId: index.modelId,
        expressId: e.expressId,
        typeName: e.typeName,
        name: e.name,
        globalId: e.globalId,
        description: e.description,
        objectType: e.objectType,
        matchField: c.matchField,
        score: c.score,
      });
    }
  }

  return orderSearchResults(results, limit);
}

/** The lines of `text` that contain `part`; a token never contains a line break. */
function* tokensContaining(text: string, part: string): Iterable<string> {
  for (let at = text.indexOf(part); at >= 0;) {
    const end = text.indexOf('\n', at);
    yield text.slice(text.lastIndexOf('\n', at) + 1, end);
    at = text.indexOf(part, end);
  }
}

function scoreOneIndex(
  index: Tier1Index,
  rawQuery: string,
  query: SearchQuery,
  looksLikeGuid: boolean,
  skip: ScanOptions['skip'],
): ScoredCandidate[] {
  const scored = new Map<number, ScoredCandidate>();
  const counts = (entryIndex: number) => !skip?.(index.modelId, index.entries[entryIndex].expressId);
  const bump = (entryIndex: number, score: number, matchField: MatchField) => {
    const prev = scored.get(entryIndex);
    if (!prev || prev.score < score) scored.set(entryIndex, { entryIndex, score, matchField });
  };

  // GUID exact — O(1) and highest-ranked.
  if (looksLikeGuid) {
    const hit = index.globalIdMap.get(rawQuery);
    if (hit !== undefined && counts(hit)) bump(hit, SCORE.GUID_EXACT, 'globalId');
  }

  // Candidates from the token postings: an entry with a token that contains a
  // query token, or whose class that query token stands for, and how many query
  // tokens it matched. The rest of the rule is shared with Tier-0.
  const hits = new Map<number, number>();
  for (const [q, qt] of query.tokens.entries()) {
    const matchedEntries = new Set<number>();
    for (const token of tokensContaining(index.tokenText, qt)) {
      for (const entryIndex of index.tokenIndex.get(token) ?? []) matchedEntries.add(entryIndex);
    }
    for (const type of query.tokenClasses[q].keys()) {
      // A name may spell a class ("ifcdoor"); only the type itself counts for an everyday word.
      for (const entryIndex of index.tokenIndex.get(type) ?? []) {
        if (index.entries[entryIndex].typeNameLower === type) matchedEntries.add(entryIndex);
      }
    }
    for (const entryIndex of matchedEntries) if (counts(entryIndex)) hits.set(entryIndex, (hits.get(entryIndex) ?? 0) + 1);
  }
  const text = (i: number) => index.entries[i];
  const matches = resolveModelMatches(hits, () => substringMatches(index.entries.keys(), text, query), text, query);
  for (const [entryIndex, m] of matches) if (counts(entryIndex)) bump(entryIndex, m.score, m.matchField);
  return Array.from(scored.values());
}
