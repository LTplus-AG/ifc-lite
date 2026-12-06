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

interface Lexeme {
  /** Whole-token keywords. */
  exact: readonly string[];
  /** Compound heads, matched at the end of a token. At least four letters. */
  heads?: readonly string[];
}

/** Names containing any of these get no preset. */
const OPT_OUT: Lexeme = {
  exact: ['insulation', 'insulated', 'isolation', 'isolatie', 'isolant', 'wool', 'glaswol', 'steenwol', 'mineralwol',
    // "Water resistant plasterboard" names a board, not a body of water.
    'resistant', 'repellent', 'resistent'],
  heads: ['wolle', 'dammung', 'dammstoff'],
};

/** Order breaks ties inside one token only; across tokens the first match wins. */
const LEXICON: ReadonlyArray<readonly [PhotorealPresetId, Lexeme]> = [
  ['glass', {
    exact: ['glass', 'glazing', 'glas', 'verglasung', 'beglazing', 'verre', 'vitrage', 'vetro', 'vidrio'],
    heads: ['glas', 'glass', 'verglasung'],
  }],
  ['water', { exact: ['water', 'wasser', 'eau', 'acqua', 'agua'] }],
  ['timber', {
    exact: ['timber', 'wood', 'lumber', 'plywood', 'osb', 'glulam', 'clt', 'holz', 'hout', 'bois', 'legno', 'madera',
      'oak', 'eiche', 'pine', 'kiefer', 'spruce', 'fichte', 'beech', 'buche', 'larch', 'larche', 'fir', 'douglas',
      'tanne', 'esche', 'walnut', 'nussbaum', 'teak', 'birch', 'birke', 'maple', 'ahorn', 'cedar', 'zeder'],
    heads: ['holz', 'hout', 'wood'],
  }],
  ['concrete', {
    exact: ['concrete', 'beton', 'cement', 'zement', 'screed', 'estrich', 'calcestruzzo', 'hormigon'],
    heads: ['beton', 'zement', 'cement', 'estrich'],
  }],
  ['brick', {
    exact: ['brick', 'masonry', 'ziegel', 'backstein', 'klinker', 'clinker', 'mauerwerk', 'baksteen', 'metselwerk',
      'brique', 'mattone', 'ladrillo', 'terracotta'],
    heads: ['ziegel', 'klinker', 'mauerwerk', 'baksteen'],
  }],
  ['metal', {
    exact: ['metal', 'metall', 'metaal', 'metallo', 'steel', 'stahl', 'staal', 'acier', 'acciaio', 'acero', 'aluminium',
      'aluminum', 'alu', 'stainless', 'iron', 'eisen', 'copper', 'kupfer', 'cuivre', 'brass', 'messing', 'bronze',
      'zinc', 'zink', 'chrome', 'chrom', 'titanium', 'titan', 'lead', 'blei'],
    heads: ['stahl', 'staal', 'metall', 'metaal', 'eisen', 'kupfer', 'aluminium'],
  }],
  // Not "emission" (low-emission glass) and not "luminaire" (whole fixture housings would glow).
  ['emissive', { exact: ['emissive', 'luminous', 'lamp', 'lampe', 'led', 'neon', 'leuchtmittel'] }],
];

function tokens(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function matches(lexeme: Lexeme, token: string): 'exact' | 'head' | null {
  if (lexeme.exact.includes(token)) return 'exact';
  return lexeme.heads?.some((head) => token.length > head.length && token.endsWith(head)) ? 'head' : null;
}

function presetForName(name: string): PhotorealPresetId | undefined {
  const words = tokens(name);
  if (words.some((word) => matches(OPT_OUT, word))) return undefined;
  for (const word of words) {
    const exact = LEXICON.find(([, lexeme]) => matches(lexeme, word) === 'exact');
    if (exact) return exact[0];
    const head = LEXICON.find(([, lexeme]) => matches(lexeme, word) === 'head');
    if (head) return head[0];
  }
  return undefined;
}

/**
 * The preset implied by an element's material names, in the caller's order
 * (`IfcMaterial.Category`, a classifying term, before the free-text `Name`).
 * The first name that matches wins.
 */
export function photorealPresetForNames(names: Iterable<string | undefined>): PhotorealPresetId | undefined {
  for (const name of names) {
    const preset = name ? presetForName(name) : undefined;
    if (preset) return preset;
  }
  return undefined;
}
