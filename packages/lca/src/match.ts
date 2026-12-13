/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Material matching: authored material name (plus the element type as a
 * hint) to ranked dataset entries. {@link Matcher} is the seam; the lexical
 * matcher here needs no network and no model, and an embedding or LLM
 * reranking matcher can replace it behind the same interface.
 */

import { materialKey, type Assignment, type MaterialQuantity } from './calculate.js';
import type { LcaDataset, LcaMaterial } from './dataset.js';
import { cleanMaterialName, fold, groupHintsFor, synonymsFor } from './normalize.js';

export interface MatchQuery {
  name: string;
  ifcType?: string;
}

export interface MatchCandidate {
  code: string;
  /** 0..1, comparable within one matcher only. */
  score: number;
}

export interface Matcher {
  match(query: MatchQuery, dataset: LcaDataset, topK: number): Promise<readonly MatchCandidate[]>;
}

const MIN_TOKEN = 3;

function tokens(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= MIN_TOKEN && !/^\d+$/.test(t));
}

/** 1 for equal tokens, 0.85 when one contains the other (German compounds), else 0. */
function tokenSimilarity(q: string, c: string): number {
  if (q === c) return 1;
  if (Math.min(q.length, c.length) >= 4 && (c.includes(q) || q.includes(c))) return 0.85;
  return 0;
}

/** Coverage of query tokens by candidate tokens: 60% mean best match, 40% single best. */
function coverage(query: readonly string[], candidate: readonly string[]): number {
  if (query.length === 0 || candidate.length === 0) return 0;
  const best = query.map((q) => Math.max(...candidate.map((c) => tokenSimilarity(q, c))));
  const mean = best.reduce((a, b) => a + b, 0) / best.length;
  return 0.6 * mean + 0.4 * Math.max(...best);
}

interface Indexed {
  material: LcaMaterial;
  nameTokens: string[];
  groupTokens: string[];
}

const index = new WeakMap<LcaDataset, Indexed[]>();

function indexed(dataset: LcaDataset): Indexed[] {
  let entries = index.get(dataset);
  if (!entries) {
    entries = dataset.materials.map((material) => ({
      material,
      nameTokens: [...tokens(material.name.de), ...tokens(material.name.fr)],
      groupTokens: tokens(material.group.de),
    }));
    index.set(dataset, entries);
  }
  return entries;
}

/** Below this many hinted entries the element-type hint is too narrow and is dropped. */
const MIN_HINTED = 10;

/** Rank dataset entries for one authored name. Synchronous; {@link lexicalMatcher} wraps it. */
export function lexicalMatch(query: MatchQuery, dataset: LcaDataset, topK = 5): MatchCandidate[] {
  const cleaned = cleanMaterialName(query.name);
  const direct = tokens(cleaned);
  const expanded = synonymsFor(fold(cleaned)).flatMap(tokens);
  if (direct.length === 0 && expanded.length === 0) return [];

  let pool = indexed(dataset);
  const hints = groupHintsFor(query.ifcType);
  if (hints.length > 0) {
    const hinted = pool.filter((e) => hints.some((h) => e.material.code.startsWith(`${h}.`)));
    if (hinted.length >= MIN_HINTED) pool = hinted;
  }

  const scored = pool.map((e) => {
    const name = Math.max(coverage(direct, e.nameTokens), 0.9 * coverage(expanded, e.nameTokens));
    const group = coverage(direct, e.groupTokens);
    return { e, score: Math.min(1, name + 0.1 * group) };
  });
  return scored
    .filter((s) => s.score > 0)
    // Ties go to the shorter, more generic name: "Hochbaubeton (ohne Bewehrung)" over a niche variant.
    .sort((a, b) => b.score - a.score || a.e.nameTokens.length - b.e.nameTokens.length || a.e.material.code.localeCompare(b.e.material.code))
    .slice(0, topK)
    .map((s) => ({ code: s.e.material.code, score: s.score }));
}

export const lexicalMatcher: Matcher = {
  match: (query, dataset, topK) => Promise.resolve(lexicalMatch(query, dataset, topK)),
};

export interface MaterialMatch {
  materialName: string;
  /** Best candidate first. Empty when nothing scored. */
  candidates: readonly MatchCandidate[];
}

export interface MatchOptions {
  matcher?: Matcher;
  topK?: number;
  /** Candidates below this score are not auto-assigned (still listed). Default 0.5. */
  minScore?: number;
}

/**
 * Match each distinct material name once, using the most frequent element
 * type among its shares as the hint, and auto-assign the best candidate when
 * it clears `minScore`.
 */
export async function matchMaterials(
  shares: readonly MaterialQuantity[],
  dataset: LcaDataset,
  options: MatchOptions = {},
): Promise<{ matches: MaterialMatch[]; assignments: Map<string, Assignment> }> {
  const { matcher = lexicalMatcher, topK = 5, minScore = 0.5 } = options;
  const typeCounts = new Map<string, Map<string, number>>();
  for (const s of shares) {
    const key = materialKey(s.materialName);
    if (!key) continue;
    const counts = typeCounts.get(key) ?? new Map<string, number>();
    if (s.ifcType) counts.set(s.ifcType, (counts.get(s.ifcType) ?? 0) + 1);
    typeCounts.set(key, counts);
  }
  const matches: MaterialMatch[] = [];
  const assignments = new Map<string, Assignment>();
  for (const [name, counts] of typeCounts) {
    const ifcType = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const candidates = await matcher.match({ name, ifcType }, dataset, topK);
    matches.push({ materialName: name, candidates });
    const best = candidates[0];
    if (best && best.score >= minScore) assignments.set(name, { code: best.code });
  }
  return { matches, assignments };
}
