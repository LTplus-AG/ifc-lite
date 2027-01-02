/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Source-scoped lexical matching for ÖKOBAUDAT and EN 15804 datasets.
 *
 * Keeps ÖKOBAUDAT's vocabulary, classification hints and generic-dataset
 * preference separate from KBOB's German/Swiss taxonomy. Ambiguous,
 * multi-material or imitation names are left unassigned for human review.
 */

import { lexicalName, normalized, withoutImitatedStone } from './clean.js';
import type { LcaDataset, LcaMaterial } from './dataset.js';
import type { MatchCandidate, MatchQuery } from './match.js';
import { nameNegations, within } from './normalize.js';
import { kindOf, numbers, sameValue, valueGroups } from './numbers.js';
import { coverage, WEIGHTS } from './score.js';
import { tokens } from './words.js';

/** ÖKOBAUDAT top-level categories plausible for an IFC entity type. */
const OEKO_TYPE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  IFCWALL: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Metalle', 'Komposite'],
  IFCSLAB: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Metalle', 'Kunststoffe'],
  IFCBEAM: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCCOLUMN: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCFOOTING: ['Mineralische Baustoffe'],
  IFCPILE: ['Mineralische Baustoffe', 'Metalle'],
  IFCROOF: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Kunststoffe', 'Metalle', 'Komposite'],
  IFCWINDOW: ['Komponenten von Fenstern und Vorhangfassaden', 'Kunststoffe', 'Holz', 'Metalle'],
  IFCDOOR: ['Holz', 'Metalle', 'Kunststoffe', 'Komponenten von Fenstern und Vorhangfassaden'],
  IFCCURTAINWALL: ['Komponenten von Fenstern und Vorhangfassaden', 'Metalle'],
  IFCCOVERING: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Kunststoffe', 'Beschichtungen', 'Metalle'],
  IFCSTAIR: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCRAILING: ['Metalle', 'Holz'],
  IFCMEMBER: ['Holz', 'Metalle'],
  IFCPLATE: ['Holz', 'Metalle', 'Mineralische Baustoffe', 'Kunststoffe'],
  IFCREINFORCINGBAR: ['Metalle'],
  IFCREINFORCINGMESH: ['Metalle'],
};

const SUBTYPE_SUFFIX = /(STANDARDCASE|ELEMENTEDCASE|FLIGHT)$/;

/**
 * Authored terms (folded) -> ÖKOBAUDAT German/English product terminology.
 * Scoped strictly to ÖKOBAUDAT/EN 15804; KBOB uses its own vocabulary in `synonyms.ts`.
 */
const OEKO_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Concrete (standard structural C25/30 default when no grade is specified)
  concrete: ['Transportbeton C25/30'],
  beton: ['Transportbeton C25/30'],
  ortbeton: ['Transportbeton C25/30'],
  'cast in situ': ['Transportbeton C25/30'],
  ihwg: ['Transportbeton C25/30'],
  stahlbeton: ['Transportbeton C25/30'],
  'reinforced concrete': ['Transportbeton C25/30'],
  'beton arme': ['Transportbeton C25/30'],
  prefabbeton: ['Betonfertigteil'],
  fertigbeton: ['Betonfertigteil'],
  vorfabriziert: ['Betonfertigteil'],
  // Masonry & mineral
  kalksandstein: ['Kalksandstein'],
  'sand lime': ['Kalksandstein'],
  'sand lime brick': ['Kalksandstein'],
  sandlime: ['Kalksandstein'],
  'calcium silicate': ['Kalksandstein'],
  mauerziegel: ['Mauerziegel'],
  backstein: ['Mauerziegel'],
  brick: ['Mauerziegel'],
  ziegel: ['Mauerziegel'],
  porenbeton: ['Porenbeton P4 05 unbewehrt', 'Porenbetonbaustoff'],
  leichtbeton: ['Leichtbetonstein', 'Porenbeton'],
  gipskartonplatte: ['Gipsbauplatte', 'Gipsplatte'],
  gipskarton: ['Gipsbauplatte', 'Gipsplatte'],
  plasterboard: ['Gipsbauplatte', 'Gipsplatte'],
  'gypsum plasterboard': ['Gipsbauplatte', 'Gipsplatte'],
  'gypsum board': ['Gipsbauplatte', 'Gipsplatte'],
  rigips: ['Gipsbauplatte', 'Gipsplatte'],
  trockenbau: ['Gipsbauplatte', 'Gipsplatte'],
  zementestrich: ['Zementestrich'],
  estrich: ['Zementestrich', 'Calciumsulfatestrich'],
  'ceramic tile': ['Steinzeugfliesen'],
  'ceramic floor tile': ['Steinzeugfliesen'],
  keramikfliese: ['Steinzeugfliesen'],
  // Timber
  holz: ['Schnittholz', 'Konstruktionsvollholz', 'Brettschichtholz'],
  wood: ['Schnittholz', 'Konstruktionsvollholz', 'Brettschichtholz'],
  timber: ['Schnittholz', 'Konstruktionsvollholz', 'Brettschichtholz'],
  bois: ['Schnittholz', 'Konstruktionsvollholz', 'Brettschichtholz'],
  hout: ['Schnittholz', 'Konstruktionsvollholz', 'Brettschichtholz'],
  glulam: ['Brettschichtholz'],
  bsh: ['Brettschichtholz'],
  kvh: ['Konstruktionsvollholz'],
  clt: ['Brettsperrholz'],
  'cross laminated timber': ['Brettsperrholz'],
  plywood: ['Sperrholzplatte', 'Furniersperrholz'],
  sheathing: ['Sperrholzplatte', 'OSB'],
  mdf: ['Mitteldichte Faserplatte'],
  // Metals
  stahl: ['Baustahl Profile', 'Stahlprofil'],
  steel: ['Baustahl Profile', 'Stahlprofil'],
  'structural steel': ['Baustahl Profile und Stabstahl', 'Baustahl'],
  acier: ['Baustahl Profile', 'Stahlprofil'],
  staal: ['Baustahl Profile', 'Stahlprofil'],
  rebar: ['Bewehrungsstahl'],
  'reinforcing steel': ['Bewehrungsstahl'],
  armierungsstahl: ['Bewehrungsstahl'],
  bewehrung: ['Bewehrungsstahl'],
  bewehrungsstahl: ['Bewehrungsstahl'],
  aluminiumprofil: ['Aluminium Profil'],
  'aluminium sheet': ['Aluminiumblech'],
  'aluminum sheet': ['Aluminiumblech'],
  aluminum: ['Aluminiumblech', 'Aluminium Profil'],
  aluminium: ['Aluminiumblech', 'Aluminium Profil'],
  edelstahl: ['Edelstahlblech'],
  kupferblech: ['Kupferbleche'],
  kupfer: ['Kupferbleche'],
  zinkblech: ['Zinkblech'],
  zink: ['Zinkblech'],
  // Insulation
  waermedaemmung: ['Mineralwolle', 'EPS-Hartschaumdämmung', 'Steinwolle'],
  daemmung: ['Mineralwolle', 'EPS-Hartschaumdämmung', 'Steinwolle'],
  insulation: ['Mineralwolle', 'EPS-Hartschaumdämmung', 'Steinwolle'],
  isolatie: ['Mineralwolle', 'EPS-Hartschaumdämmung', 'Steinwolle'],
  mineralwolle: ['Mineralwolle'],
  'mineral wool': ['Mineralwolle'],
  'stone wool': ['Steinwolle', 'Mineralwolle'],
  steinwolle: ['Steinwolle', 'Mineralwolle'],
  eps: ['EPS-Hartschaumdämmung'],
  xps: ['Extrudierter Polystyrol Dämmstoff (XPS)'],
  'extruded polystyrene': ['Extrudierter Polystyrol Dämmstoff (XPS)'],
  holzfaserdaemmplatte: ['Holzfaserdämmplatte', 'Holzfaserdämmstoffplatte'],
  schaumglas: ['Schaumglas Dämmstoff'],
  zellulose: ['Zellulosefaser'],
  einblasdaemmung: ['Einblas-Dämmstoff'],
  // Glazing, membranes & flooring
  isolierverglasung: ['Isolierglas', 'Dreifachverglasung'],
  'triple glazing': ['Dreifachverglasung'],
  'double glazing': ['Isolierglas 2-Scheiben'],
  verglasung: ['Isolierglas', 'Dreifachverglasung'],
  glass: ['Isolierglas', 'Dreifachverglasung'],
  glas: ['Isolierglas', 'Dreifachverglasung'],
  epdm: ['Dachbahnen EPDM'],
  dachbahn: ['Dachbahnen', 'Bitumenbahnen'],
  bitumenbahn: ['Bitumenbahnen'],
  bitumen: ['Bitumenbahnen'],
  bodenbelag: ['Fußbodenbelag'],
  parkett: ['Mehrschichtparkett', 'Massivholzparkett'],
};

/** Distinct broad material families: naming two unrelated ones in one query stays for review. */
const MATERIAL_FAMILIES: ReadonlyArray<{ id: string; words: readonly string[] }> = [
  { id: 'concrete', words: ['beton', 'concrete', 'ortbeton', 'transportbeton', 'stahlbeton', 'porenbeton'] },
  { id: 'timber', words: ['holz', 'wood', 'timber', 'bois', 'hout', 'glulam', 'brettschichtholz', 'konstruktionsvollholz', 'brettsperrholz', 'sperrholz', 'plywood', 'mdf', 'spanplatte', 'parkett'] },
  { id: 'metal', words: ['stahl', 'steel', 'acier', 'staal', 'aluminium', 'aluminum', 'kupfer', 'copper', 'zink', 'zinc', 'edelstahl'] },
  { id: 'insulation', words: ['daemmung', 'waermedaemmung', 'insulation', 'isolatie', 'mineralwolle', 'steinwolle', 'glaswolle', 'eps', 'xps', 'schaumglas', 'zellulose'] },
  { id: 'masonry', words: ['ziegel', 'mauerziegel', 'backstein', 'brick', 'kalksandstein', 'sandlime'] },
  { id: 'gypsum', words: ['gips', 'gypsum', 'gipskarton', 'gipskartonplatte', 'gipsbauplatte', 'gipsputz', 'plasterboard', 'rigips'] },
  { id: 'glass', words: ['glas', 'glass', 'verre', 'glazing', 'verglasung', 'isolierglas', 'dreifachverglasung'] },
  { id: 'membrane', words: ['epdm', 'bitumen', 'bitumenbahn', 'pvc'] },
];

/** Compound exceptions that legitimately combine words from two families (`Holzfaserdaemmplatte`, `Stahlbeton`, `Schaumglas`). */
const ALLOWED_FAMILY_COMBO = new Set([
  'concrete+metal', // reinforced concrete (`Stahlbeton`, `Béton armé`, `Bewehrungsstahl` aside)
  'insulation+timber', // `Holzfaserdämmplatte`
  'glass+insulation', // `Schaumglas`, `Glaswolle`
  'insulation+masonry', // insulated brick
]);

/** Non-product / EoL / MEP service entries penalized when matching architectural elements. */
const NON_ARCHITECTURAL_GROUPS = new Set(['Gebäudetechnik', 'End of Life', 'Sonstige']);
const SERVICE_PREFIX = /^(?:pumpen von|verbrennung|nutzung\s*-|eloxieren von|transport\b)/i;
const GRANULATE_WORD = /\b(?:granulat|schuettung|schüttung)\b/i;
const MODIFIED_WOOD = /\b(?:acetyliert|acetylated|thermisch behandelt|thermally treated)\b/i;
/** Generic CAD/BIM placeholder words that never name a building material on their own. */
const GENERIC_PLACEHOLDERS = new Set([
  'solid', 'default', 'generic', 'material', 'standard', 'normal', 'basic', 'unknown', 'none', 'unnamed',
  'fill', 'gradient', 'radial', 'hatch', 'virtual', 'white', 'black', 'grey', 'gray', 'layer', 'surface',
]);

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
  // Longest multi-word keys first, then single words.
  const keys = Object.keys(OEKO_SYNONYMS).sort((a, b) => b.length - a.length);
  const matchedSpans = new Set<string>();
  for (const key of keys) {
    const re = new RegExp(`(?:^| )${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);
    if (re.test(joined)) {
      // Skip a single-word key already covered by a longer matched phrase.
      if (!key.includes(' ') && [...matchedSpans].some((span) => span.split(' ').includes(key))) continue;
      matchedSpans.add(key);
      for (const term of OEKO_SYNONYMS[key]) addTarget(term);
    }
  }
  return { direct: words, targets };
}

function hintedOekoGroups(ifcType: string | undefined): readonly string[] | undefined {
  if (!ifcType) return undefined;
  const upper = ifcType.toUpperCase();
  return OEKO_TYPE_GROUPS[upper] ?? OEKO_TYPE_GROUPS[upper.replace(SUBTYPE_SUFFIX, '')];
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
  const words = tokens(cleaned);
  if (words.length === 0) return true;
  // Pure CAD/BIM placeholder names (`Solid 397409098`, `Default Material 01`, `Radial Gradient Fill`) must stay for review.
  if (words.every((w) => GENERIC_PLACEHOLDERS.has(w))) return true;
  const families = matchedFamilies(words);
  if (families.size >= 2) {
    const pair = [...families].sort().join('+');
    // Allow concrete+metal ONLY when it's actually reinforced concrete, never `Stahl Beton` or `Beton Holz`.
    if (!ALLOWED_FAMILY_COMBO.has(pair)) return true;
    if (pair === 'concrete+metal' && !/stahlbeton|bewehr|arm[ei]|reinforced/i.test(cleaned)) return true;
  }
  // Never auto-assign a process/service entry (e.g. pumping/incineration) to a generic material name.
  if (SERVICE_PREFIX.test(material.name.de)) return true;
  // Require at least one concrete/timber/etc. family word or strong direct lexical overlap.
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
  const { excluded } = nameNegations(authoredName);
  const excludedWords = excluded.map((x) => x.split(' '));
  const { direct, targets } = expandOekoTerms(cleaned);
  if (direct.length === 0 && targets.length === 0) return [];

  const hinted = hintedOekoGroups(query.ifcType);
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
      const granulateMul = GRANULATE_WORD.test(e.material.name.de) && !GRANULATE_WORD.test(cleaned) ? 0.7 : 1;
      const modWoodMul = (MODIFIED_WOOD.test(e.material.name.de) || MODIFIED_WOOD.test(e.material.name.en ?? ''))
        && !MODIFIED_WOOD.test(cleaned) ? 0.72 : 1;
      const conflictMul = numberConflicts(e, queryGroups) ? 0.45 : 1;
      const rawScore = (base + groupBonus) * hintMul * typeMul * serviceMul * granulateMul * modWoodMul * conflictMul;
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
