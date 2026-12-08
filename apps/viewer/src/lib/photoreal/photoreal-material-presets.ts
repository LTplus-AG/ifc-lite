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
 * ends with a compound head (`Stahlbeton` ends with `beton`, `Isolierglas`
 * with `glas`), or else starts with a stem (`Isolierplatte`), which covers
 * German and Dutch compounds. Dämm- is matched on the unfolded name, where
 * it differs from Damm- (dam). Short keywords never
 * match as suffixes (`clamp` is not a lamp). Opt-out words rule presets
 * out for the whole element: mineral wool or cellular glass rules out all, so
 * `Glaswolle` is not glazing; any other insulation word rules out all but
 * glass, so a foil-faced board is not metal but `Insulation glass` is glazing;
 * a glass- or steel-fibre composite rules out the look of its fibres, so
 * `Glass fibre reinforced concrete` is concrete.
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

type OptOut = 'wool' | 'insulation' | 'isolation' | 'composite';
type Target = PhotorealPresetId | OptOut;

const ALL_PRESETS = Object.keys(PHOTOREAL_PRESETS) as PhotorealPresetId[];

const KEEP_GLASS: ReadonlySet<PhotorealPresetId> = new Set(ALL_PRESETS.filter((preset) => preset !== 'glass'));

/** The presets each opt-out rules out for every name of the element. */
const RULES_OUT: Readonly<Record<OptOut, ReadonlySet<PhotorealPresetId>>> = {
  // Mineral wool and cellular glass are never glazing, metal or anything else here.
  wool: new Set(ALL_PRESETS),
  // An insulation word also names insulating glazing ("Isolatie glas"), so only glass is kept.
  insulation: KEEP_GLASS,
  isolation: KEEP_GLASS,
  // The opaque matrix shows, not the glass or steel fibres (a GRP water tank is not water).
  composite: new Set(['glass', 'water', 'metal']),
};

const isOptOut = (target: Target): target is OptOut => target in RULES_OUT;

/**
 * `exact` keywords match a whole token. `heads` also match the end of a
 * compound token and are at least four letters long. `stems` match the start
 * of a token that no head matched (`Isolierplatte`, but `Isolierglas` stays
 * glass). `unless` words anywhere in the name cancel that target only. Across
 * tokens, the first match wins.
 */
const LEXICON: ReadonlyArray<{
  target: Target; exact: readonly string[]; heads?: readonly string[]; stems?: readonly string[];
  unless?: readonly string[];
}> = [
  { target: 'wool', exact: ['wool', 'glaswol', 'steenwol', 'mineralwol', 'foamglas', 'foamglass'], heads: ['wolle', 'schaumglas'] },
  // German Dämm- words are also found before folding (see `DAEMM`); these heads catch dropped umlauts.
  {
    target: 'insulation',
    exact: ['insulation', 'insulating', 'isolant'],
    heads: ['dammung', 'dammstoff', 'isolatie'],
    stems: ['isolier', 'isolatie'],
  },
  // "Isolation" and "Isolierung" can also be a valve, a joint or a vibration mount.
  {
    target: 'isolation',
    exact: ['isolation'],
    heads: ['isolierung'],
    unless: ['valve', 'valves', 'joint', 'joints', 'bearing', 'bearings', 'mount', 'mounts', 'isolator', 'vibration',
      'seismic', 'schwingungs', 'schwingungsisolierung'],
  },
  {
    target: 'composite',
    exact: ['fiberglass', 'fibreglass', 'fiberglas', 'fibreglas', 'fibre', 'fiber', 'faser', 'grp'],
    heads: ['glasfaser', 'stahlfaser'],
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
const STEMS = LEXICON.flatMap(({ target, stems = [] }) => stems.map((stem) => [stem, target] as const));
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
  return HEADS.find(([head]) => token.length > head.length && token.endsWith(head))?.[1]
    ?? STEMS.find(([stem]) => token.length > stem.length && token.startsWith(stem))?.[1];
}

/** Material names repeat across thousands of elements; classify each string once. */
const byName = new Map<string, readonly Target[]>();
/** Bounds the memo across a long session of loaded and unloaded models. */
const MAX_MEMOISED_NAMES = 4096;

/**
 * German Dämm- (insulation), told apart from Damm- (dam, embankment) and
 * Dämmer- (twilight) before umlauts fold away.
 */
const DAEMM = /d(?:\u00e4|ae)mm(?!er)/iu;

/** A name's targets in token order, then a Dämm- insulation target, without those its `unless` words cancel. */
function targetsOf(name: string): readonly Target[] {
  const known = byName.get(name);
  if (known) return known;
  if (byName.size >= MAX_MEMOISED_NAMES) byName.clear();
  const words = tokens(name);
  const cancelled = new Set(UNLESS.filter(([word]) => words.includes(word)).map(([, target]) => target));
  // NFC so a decomposed `a` plus combining diaeresis still reads as `ä`.
  const daemm: Target[] = DAEMM.test(name.normalize('NFC')) ? ['insulation'] : [];
  const targets = [...words.map(tokenTarget), ...daemm]
    .filter((target): target is Target => !!target && !cancelled.has(target));
  byName.set(name, targets);
  return targets;
}

/**
 * The preset implied by an element's material names, in the caller's order
 * (`IfcMaterial.Category`, a classifying term, before the free-text `Name`).
 * The first preset named wins, unless an opt-out in any name rules it out
 * (`RULES_OUT`): a `Glass` category does not make `Glass wool` or `Glass
 * fibre board` glazing.
 */
export function photorealPresetForNames(names: Iterable<string | undefined>): PhotorealPresetId | undefined {
  const targets = Array.from(names, (name) => (name ? targetsOf(name) : [])).flat();
  const optOuts = targets.filter(isOptOut);
  return targets.find((target): target is PhotorealPresetId =>
    !isOptOut(target) && !optOuts.some((optOut) => RULES_OUT[optOut].has(target)));
}
