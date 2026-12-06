/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Name-based material presets for Render mode (#12436).
 *
 * Most IFC files author a colour but no finish, so every surface would trace
 * as the same matte dielectric. A preset supplies the finish an
 * `IfcMaterial` name or category implies: glazing transmits, steel reflects,
 * concrete stays rough. It fills only what the file left out; the caller
 * lets authored values win (see `photorealMaterialParams`).
 *
 * Matching is lexical and deliberately small. Names are folded to ASCII
 * lower case and split into letter tokens. A token matches a keyword exactly,
 * or ends with a compound head (`Stahlbeton` ends with `beton`, `Isolierglas`
 * with `glas`), which covers German and Dutch compounds. Short keywords never
 * match as suffixes (`clamp` is not a lamp). Insulation names opt out
 * entirely, so `Glaswolle` and `Glass wool` are not glazing.
 */

export type PhotorealPresetId = 'glass' | 'metal' | 'concrete' | 'timber' | 'brick' | 'water' | 'emissive';

export interface PhotorealPreset {
  metalness: number;
  roughness: number;
  /** OpenPBR `specularIor`; omitted means MuTracer's 1.5. */
  ior?: number;
  /** OpenPBR `baseDiffuseRoughness`: flatter, chalkier diffuse for porous mineral surfaces. */
  diffuseRoughness?: number;
  transmissive?: boolean;
  emissive?: boolean;
}

/** Neutral, vendor-independent finishes. Colours stay the file's own. */
export const PHOTOREAL_PRESETS: Readonly<Record<PhotorealPresetId, PhotorealPreset>> = {
  glass: { metalness: 0, roughness: 0.05, ior: 1.5, transmissive: true },
  water: { metalness: 0, roughness: 0.02, ior: 1.33, transmissive: true },
  metal: { metalness: 1, roughness: 0.35 },
  concrete: { metalness: 0, roughness: 0.85, diffuseRoughness: 0.5 },
  brick: { metalness: 0, roughness: 0.9, diffuseRoughness: 0.6 },
  timber: { metalness: 0, roughness: 0.6, diffuseRoughness: 0.3 },
  emissive: { metalness: 0, roughness: 0.9, emissive: true },
};

/** A preset, or `null` to opt the whole name out ("Glass wool" is insulation, not glazing). */
type Target = PhotorealPresetId | null;

/**
 * `exact` keywords match a whole token. `heads` also match the end of a
 * compound token and are at least four letters long. `unless` words anywhere
 * in the name cancel that target only. Across tokens, the first match wins;
 * an opt-out anywhere wins over all of them.
 */
const LEXICON: ReadonlyArray<{
  target: Target; exact: readonly string[]; heads?: readonly string[]; unless?: readonly string[];
}> = [
  {
    target: null,
    // Mineral wool and opaque glass-fibre composites (GFRC, GRP, FOAMGLAS). Not "insulation" on its
    // own: "Isolatie glas" is insulating glazing. Every entry is a glazing look-alike, which is why an
    // opt-out rules out only the transmissive presets in an element's other names.
    exact: ['wool', 'glaswol', 'steenwol', 'mineralwol', 'foamglas', 'foamglass', 'fiberglass', 'fibreglass',
      'fibre', 'fiber', 'grp'],
    heads: ['wolle', 'dammung', 'dammstoff'],
  },
  {
    target: 'glass',
    exact: ['glazing', 'beglazing', 'verre', 'vitrage', 'vetro', 'vidrio'],
    heads: ['glas', 'glass', 'verglasung'],
  },
  // "Water resistant plasterboard" names a board, not a body of water.
  { target: 'water', exact: ['water', 'wasser', 'eau', 'acqua', 'agua'], unless: ['resistant', 'repellent', 'resistent', 'proof'] },
  {
    target: 'timber',
    exact: ['timber', 'lumber', 'plywood', 'osb', 'glulam', 'clt', 'bois', 'legno', 'madera', 'oak', 'eiche', 'pine',
      'kiefer', 'spruce', 'fichte', 'beech', 'buche', 'larch', 'larche', 'fir', 'douglas', 'tanne', 'esche', 'walnut',
      'nussbaum', 'teak', 'birch', 'birke', 'maple', 'ahorn', 'cedar', 'zeder'],
    heads: ['holz', 'hout', 'wood'],
  },
  {
    target: 'concrete',
    exact: ['concrete', 'screed', 'calcestruzzo', 'hormigon'],
    heads: ['beton', 'zement', 'cement', 'estrich'],
  },
  {
    target: 'brick',
    exact: ['brick', 'masonry', 'backstein', 'clinker', 'metselwerk', 'brique', 'mattone', 'ladrillo', 'terracotta'],
    heads: ['ziegel', 'klinker', 'mauerwerk', 'baksteen'],
  },
  {
    target: 'metal',
    exact: ['metal', 'metallo', 'steel', 'acier', 'acciaio', 'acero', 'aluminum', 'alu', 'stainless', 'iron', 'copper',
      'cuivre', 'brass', 'messing', 'bronze', 'zinc', 'zink', 'chrome', 'chrom', 'titanium'],
    heads: ['stahl', 'staal', 'metall', 'metaal', 'eisen', 'kupfer', 'aluminium'],
  },
  // Not "emission" (low-emission glass) and not "luminaire" (whole fixture housings would glow).
  { target: 'emissive', exact: ['emissive', 'luminous', 'lamp', 'lampe', 'led', 'neon', 'leuchtmittel'] },
];

const EXACT = new Map<string, Target>(
  LEXICON.flatMap(({ target, exact, heads = [] }) => [...exact, ...heads].map((word) => [word, target] as const)),
);
const HEADS = LEXICON.flatMap(({ target, heads = [] }) => heads.map((head) => [head, target] as const));
const UNLESS = LEXICON.flatMap(({ target, unless = [] }) => unless.map((word) => [word, target] as const));

function tokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\u00df/g, 'ss')
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function tokenTarget(token: string): Target | undefined {
  if (EXACT.has(token)) return EXACT.get(token);
  return HEADS.find(([head]) => token.length > head.length && token.endsWith(head))?.[1];
}

/** Material names repeat across thousands of elements; classify each string once. */
const byName = new Map<string, Target | undefined>();
/** Bounds the memo across a long session of loaded and unloaded models. */
const MAX_MEMOISED_NAMES = 4096;

/** A name's preset, `null` when it opts out, or `undefined` when nothing matches. */
function targetForName(name: string): Target | undefined {
  if (byName.has(name)) return byName.get(name);
  if (byName.size >= MAX_MEMOISED_NAMES) byName.clear();
  const words = tokens(name);
  const targets = words.map(tokenTarget);
  const cancelled = new Set(UNLESS.filter(([word]) => words.includes(word)).map(([, target]) => target));
  const target = targets.includes(null)
    ? null
    : targets.find((target): target is PhotorealPresetId => !!target && !cancelled.has(target));
  byName.set(name, target);
  return target;
}

/**
 * The preset implied by an element's material names, in the caller's order
 * (`IfcMaterial.Category`, a classifying term, before the free-text `Name`).
 * The first name that matches wins. A name that opts out gets no preset, and
 * it also rules out the transmissive presets for the other names: a `Glass`
 * category does not make `Glass wool insulation` glazing, but a `Concrete`
 * category still makes `Glass fibre reinforced concrete` concrete.
 */
export function photorealPresetForNames(names: Iterable<string | undefined>): PhotorealPresetId | undefined {
  const targets = Array.from(names, (name) => (name ? targetForName(name) : undefined));
  const optedOut = targets.includes(null);
  return targets.find((target): target is PhotorealPresetId =>
    !!target && !(optedOut && PHOTOREAL_PRESETS[target].transmissive));
}
