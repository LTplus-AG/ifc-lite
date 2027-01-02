/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Source-scoped lexical matching for ÖKOBAUDAT and EN 15804 datasets.
 *
 * Keeps ÖKOBAUDAT's vocabulary, classification hints, finished-product guard,
 * reinforced-concrete guard, and generic-dataset preference separate from
 * KBOB's German/Swiss taxonomy. Ambiguous, multi-material, bare broad-category,
 * or unreinforced-for-reinforced-concrete matches stay unassigned for review.
 */

import { folded, lexicalName, normalized, withoutImitatedStone } from './clean.js';
import type { LcaDataset, LcaMaterial } from './dataset.js';
import type { MatchCandidate, MatchQuery } from './match.js';
import { nameNegations, within } from './normalize.js';
import { kindOf, numbers, sameValue, valueGroups } from './numbers.js';
import {
  ALLOWED_FAMILY_COMBO,
  COMPONENT_GROUP,
  FINISHED_COMPONENT_WORDS,
  GENERIC_PLACEHOLDERS,
  GLAZING_QUERY_WORDS,
  GRANULATE_WORD,
  isBareAmbiguousCategory,
  isFinishedComponentEntry,
  isUnreinforcedForReinforcedConcrete,
  MATERIAL_FAMILIES,
  MODIFIED_WOOD,
  NON_ARCHITECTURAL_GROUPS,
  OEKO_SYNONYMS,
  OEKO_TYPE_GROUPS,
  SERVICE_PREFIX,
} from './oekobaudat-vocab.js';
import { coverage, WEIGHTS } from './score.js';
import { tokens } from './words.js';

const SUBTYPE_SUFFIX = /(STANDARDCASE|ELEMENTEDCASE|FLIGHT)$/;

/** Prefer generic & representative datasets over brand-specific EPDs when query names no brand. */
function datasetTypeMultiplier(material: LcaMaterial, queryWords: readonly string[]): number {
  const t = material.datasetType?.toLowerCase() ?? '';
  if (t === 'generic dataset') return 1.1;
  if (t === 'representative dataset') return 1.08;
  if (t === 'average dataset') return 1.0;
  if (t === 'specific dataset') {
    const ownerTokens = material.owner ? tokens(material.owner) : [];
    const namesOwner = ownerTokens.some((ot) => ot.length >= 4 && queryWords.includes(ot));
    return namesOwner ? 1.04 : 0.84;
  }
  return 0.95;
}

interface OekoIndexed {
  material: LcaMaterial;
  nameTokens: string[];
  groupTokens: string[];
  values: ReadonlySet<string>;
  groupKeys: ReadonlySet<string>;
  numberCount: number;
  isService: boolean;
  isComponent: boolean;
}

const oekoIndexCache = new WeakMap<LcaDataset, OekoIndexed[]>();

function getOekoIndex(dataset: LcaDataset): OekoIndexed[] {
  let entries = oekoIndexCache.get(dataset);
  if (!entries) {
    entries = dataset.materials.map((material) => {
      const texts = [material.name.de, material.name.en ?? '', material.name.fr].filter(Boolean);
      const nameTokens = [...new Set(texts.flatMap((t) => tokens(t)))];
      const groupTexts = [material.group.de, material.group.en ?? '', material.classification ?? ''].filter(Boolean);
      const groupTokens = [...new Set(groupTexts.flatMap((t) => tokens(t)))];
      const nameNums = texts.flatMap((t) => numbers(t));
      const values = new Set(texts.flatMap((t) => valueGroups(t)));
      const groupKeys = new Set(texts.flatMap((t) => valueGroups(t, true)));
      return {
        material,
        nameTokens,
        groupTokens,
        values,
        groupKeys,
        numberCount: new Set(nameNums.map((n) => n.value)).size,
        isService: SERVICE_PREFIX.test(material.name.de) || NON_ARCHITECTURAL_GROUPS.has(material.group.de),
        isComponent: isFinishedComponentEntry(material),
      };
    });
    oekoIndexCache.set(dataset, entries);
  }
  return entries;
}

function expandOekoTerms(cleaned: string): { direct: string[]; targets: string[][] } {
  const words = tokens(cleaned);
  const joined = words.join(' ');
  const targets: string[][] = [];
  const seen = new Set<string>();
  const addTarget = (phrase: string) => {
    const ts = tokens(phrase);
    const key = ts.join(' ');
    if (ts.length > 0 && !seen.has(key)) {
      seen.add(key);
      targets.push(ts);
    }
  };
  const keys = Object.keys(OEKO_SYNONYMS).sort((a, b) => b.length - a.length);
  const matchedSpans = new Set<string>();
  for (const key of keys) {
    const re = new RegExp(`(?:^| )${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);
    if (re.test(joined)) {
      if (!key.includes(' ') && [...matchedSpans].some((span) => span.split(' ').includes(key))) continue;
      matchedSpans.add(key);
      for (const term of OEKO_SYNONYMS[key]) addTarget(term);
    }
  }
  return { direct: words, targets };
}

function hintedOekoGroups(ifcType: string | undefined, queryAsksComponent: boolean): readonly string[] | undefined {
  if (!ifcType) return undefined;
  const upper = ifcType.toUpperCase();
  const base = OEKO_TYPE_GROUPS[upper] ?? OEKO_TYPE_GROUPS[upper.replace(SUBTYPE_SUFFIX, '')];
  if (!base) return undefined;
  if (queryAsksComponent && (upper.startsWith('IFCWINDOW') || upper.startsWith('IFCDOOR') || upper.startsWith('IFCCURTAINWALL'))) {
    return [COMPONENT_GROUP, ...base];
  }
  return base;
}

function holdsSame(keys: Iterable<string>, key: string): boolean {
  for (const k of keys) if (sameValue(key, k)) return true;
  return false;
}

function numberConflicts(e: OekoIndexed, queryGroups: readonly string[]): boolean {
  const stated = [...e.values];
  return (['grade', 'percent'] as const).some((kind) => {
    const asked = queryGroups.filter((k) => kindOf(k) === kind);
    const has = stated.filter((v) => kindOf(v) === kind);
    if (asked.length === 0 || has.length === 0) return false;
    return asked.some((k) => !holdsSame(has, k)) && has.some((v) => !holdsSame(asked, v));
  });
}

function matchedFamilies(words: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const w of words) {
    for (const fam of MATERIAL_FAMILIES) {
      if (fam.words.some((fw) => w === fw || (fw.length >= 4 && within(w, fw)))) {
        found.add(fam.id);
      }
    }
  }
  return found;
}

/** Whether an ÖKOBAUDAT lexical match is ambiguous/uncertain and must stay for human review. */
export function oekobaudatUndecided(materialName: string, material: LcaMaterial): boolean {
  const read = normalized(materialName);
  if (withoutImitatedStone(read) !== read) return true;
  const cleaned = lexicalName(read);
  const cleanedFolded = folded(cleaned);
  const words = tokens(cleaned);
  if (words.length === 0) return true;
  if (words.every((w) => GENERIC_PLACEHOLDERS.has(w))) return true;
  if (isBareAmbiguousCategory(words, cleanedFolded)) return true;

  // Never auto-assign reinforced concrete (`Stahlbeton`, `Béton armé`, `Reinforced concrete`)
  // to an unreinforced concrete dataset: reinforcing steel is not included.
  if (isUnreinforcedForReinforcedConcrete(materialName, material)) return true;

  // Never auto-assign a generic material name to a finished component (e.g. "Holz" -> "Holz-Blendrahmen").
  const queryAsksComponent = FINISHED_COMPONENT_WORDS.test(cleanedFolded) || GLAZING_QUERY_WORDS.test(cleanedFolded);
  if (!queryAsksComponent && isFinishedComponentEntry(material)) return true;

  const families = matchedFamilies(words);
  if (families.size >= 2) {
    const pair = [...families].sort().join('+');
    if (!ALLOWED_FAMILY_COMBO.has(pair)) return true;
    if (pair === 'concrete+metal' && !/stahlbeton|bewehr|arm[ei]|reinforced/i.test(cleanedFolded)) return true;
  }
  if (SERVICE_PREFIX.test(material.name.de)) return true;

  const queryGroups = valueGroups(cleaned);
  if (queryGroups.length > 0) {
    const eValues = new Set([...valueGroups(material.name.de), ...valueGroups(material.name.en ?? '')]);
    const stated = [...eValues];
    for (const kind of ['grade', 'percent'] as const) {
      const asked = queryGroups.filter((k) => kindOf(k) === kind);
      const has = stated.filter((v) => kindOf(v) === kind);
      if (asked.length > 0 && has.length > 0 && asked.some((k) => !holdsSame(has, k))) return true;
    }
  }
  return false;
}

/** Rank ÖKOBAUDAT / EN 15804 entries for one authored material name. */
export function oekobaudatLexicalMatch(query: MatchQuery, dataset: LcaDataset, topK = 5): MatchCandidate[] {
  const authoredName = normalized(query.name);
  const cleaned = lexicalName(authoredName);
  const cleanedFolded = folded(cleaned);
  const { excluded } = nameNegations(authoredName);
  const excludedWords = excluded.map((x) => x.split(' '));
  const { direct, targets } = expandOekoTerms(cleaned);
  if (direct.length === 0 && targets.length === 0) return [];

  const queryAsksComponent = FINISHED_COMPONENT_WORDS.test(cleanedFolded) || GLAZING_QUERY_WORDS.test(cleanedFolded);
  const hinted = hintedOekoGroups(query.ifcType, queryAsksComponent);
  const hintCovers = hinted !== undefined && dataset.materials.some((m) => hinted.includes(m.group.de));
  const queryGroups = valueGroups(cleaned);
  const queryLengths = new Set(numbers(cleaned).flatMap((n) => (n.mm ? [n.mm] : [])));

  const scored = getOekoIndex(dataset)
    .filter((e) => !excludedWords.some((ew) => ew.every((w) => e.nameTokens.some((t) => t === w || within(t, w)))))
    .map((e) => {
      const directScore = coverage(direct, e.nameTokens);
      let synScore = 0;
      for (const term of targets) {
        const s = coverage(term, e.nameTokens);
        if (s > synScore) synScore = s;
      }
      const base = Math.max(directScore, 0.96 * synScore);
      if (base <= 0) return null;
      const groupBonus = WEIGHTS.group * coverage(direct, e.groupTokens);
      const inHint = !hintCovers || hinted!.includes(e.material.group.de);
      const hintMul = inHint ? 1 : WEIGHTS.offHint;
      const typeMul = datasetTypeMultiplier(e.material, direct);
      const serviceMul = e.isService && !(query.ifcType && /PIPE|DUCT|FLOW|ENERGY/i.test(query.ifcType)) ? 0.55 : 1;
      const componentMul = e.isComponent && !queryAsksComponent ? 0.25 : 1;
      const granulateMul = GRANULATE_WORD.test(e.material.name.de) && !GRANULATE_WORD.test(cleaned) ? 0.7 : 1;
      const modWoodMul = (MODIFIED_WOOD.test(e.material.name.de) || MODIFIED_WOOD.test(e.material.name.en ?? ''))
        && !MODIFIED_WOOD.test(cleaned) ? 0.72 : 1;
      const conflictMul = numberConflicts(e, queryGroups) ? 0.45 : 1;
      const rawScore = (base + groupBonus) * hintMul * typeMul * serviceMul * componentMul * granulateMul * modWoodMul * conflictMul;
      const score = Math.min(1, rawScore);
      const sharedGroups = queryGroups.reduce((n, k) => n + (e.groupKeys.has(k) ? 2 : holdsSame(e.groupKeys, k) ? 1 : 0), 0);
      const sharedLengths = [...queryLengths].filter((mm) => e.groupKeys.has(`len:${mm}`)).length;
      return { e, rawScore, score, sharedGroups, sharedLengths, directScore, synScore };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.score > 0);

  return scored
    .sort((a, b) =>
      b.sharedGroups - a.sharedGroups && (Math.abs(b.rawScore - a.rawScore) < 0.08 ? b.sharedGroups - a.sharedGroups : 0) ||
      b.rawScore - a.rawScore ||
      b.sharedGroups - a.sharedGroups ||
      b.sharedLengths - a.sharedLengths ||
      b.directScore - a.directScore ||
      b.synScore - a.synScore ||
      a.e.nameTokens.length - b.e.nameTokens.length ||
      a.e.numberCount - b.e.numberCount ||
      (a.e.material.code < b.e.material.code ? -1 : 1))
    .slice(0, topK)
    .map((s) => ({ code: s.e.material.code, score: s.score }));
}
