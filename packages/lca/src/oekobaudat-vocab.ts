/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Vocabulary, category hints, and review-hold rules scoped strictly to
 * ÖKOBAUDAT and EN 15804 datasets. Kept separate from KBOB's `synonyms.ts`.
 */

import { folded, lexicalName, normalized } from './clean.js';
import type { LcaMaterial } from './dataset.js';

/** ÖKOBAUDAT top-level bulk material categories plausible for an IFC entity type. */
export const OEKO_TYPE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  IFCWALL: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Metalle', 'Komposite'],
  IFCSLAB: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Metalle', 'Kunststoffe'],
  IFCBEAM: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCCOLUMN: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCFOOTING: ['Mineralische Baustoffe'],
  IFCPILE: ['Mineralische Baustoffe', 'Metalle'],
  IFCROOF: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Kunststoffe', 'Metalle', 'Komposite'],
  // Bulk material groups only; window/facade assemblies are hinted only when the query names glazing/frames.
  IFCWINDOW: ['Holz', 'Metalle', 'Kunststoffe'],
  IFCDOOR: ['Holz', 'Metalle', 'Kunststoffe'],
  IFCCURTAINWALL: ['Metalle', 'Kunststoffe'],
  IFCCOVERING: ['Mineralische Baustoffe', 'Holz', 'Dämmstoffe', 'Kunststoffe', 'Beschichtungen', 'Metalle'],
  IFCSTAIR: ['Mineralische Baustoffe', 'Holz', 'Metalle'],
  IFCRAILING: ['Metalle', 'Holz'],
  IFCMEMBER: ['Holz', 'Metalle'],
  IFCPLATE: ['Holz', 'Metalle', 'Mineralische Baustoffe', 'Kunststoffe'],
  IFCREINFORCINGBAR: ['Metalle'],
  IFCREINFORCINGMESH: ['Metalle'],
};

export const COMPONENT_GROUP = 'Komponenten von Fenstern und Vorhangfassaden';

/**
 * Authored terms (folded) -> ÖKOBAUDAT German/English product terminology.
 * Covers DE, EN, FR, IT, and NL authored BIM names.
 */
export const OEKO_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Concrete (standard structural C25/30 default when no grade is specified)
  concrete: ['Transportbeton C25/30'],
  beton: ['Transportbeton C25/30'],
  calcestruzzo: ['Transportbeton C25/30'],
  ortbeton: ['Transportbeton C25/30'],
  'cast in situ': ['Transportbeton C25/30'],
  ihwg: ['Transportbeton C25/30'],
  stahlbeton: ['Transportbeton C25/30'],
  'reinforced concrete': ['Transportbeton C25/30'],
  'beton arme': ['Transportbeton C25/30'],
  'calcestruzzo armato': ['Transportbeton C25/30'],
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
  leichtbeton: ['Leichtbetonstein', 'Porenbeton P4 05 unbewehrt'],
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
  // Timber (generic solid sawn timber first, never finished window/door frames)
  holz: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  wood: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  timber: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  bois: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  legno: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  hout: ['Schnittholz Fichte', 'Schnittholz Kiefer', 'Konstruktionsvollholz'],
  glulam: ['Brettschichtholz'],
  bsh: ['Brettschichtholz'],
  kvh: ['Konstruktionsvollholz'],
  clt: ['Brettsperrholz'],
  'cross laminated timber': ['Brettsperrholz'],
  plywood: ['Sperrholzplatte', 'Furniersperrholz'],
  sheathing: ['Sperrholzplatte', 'OSB'],
  mdf: ['Mitteldichte Faserplatte'],
  // Metals
  stahl: ['Baustahl Profile und Stabstahl', 'Stahlprofil verzinkt'],
  steel: ['Baustahl Profile und Stabstahl', 'Stahlprofil verzinkt'],
  'structural steel': ['Baustahl Profile und Stabstahl', 'Baustahl'],
  acier: ['Baustahl Profile und Stabstahl', 'Stahlprofil verzinkt'],
  acciaio: ['Baustahl Profile und Stabstahl', 'Stahlprofil verzinkt'],
  staal: ['Baustahl Profile und Stabstahl', 'Stahlprofil verzinkt'],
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
  // Insulation (specific types only; bare generic insulation stays for review)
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
  // Glazing, membranes & flooring (specific glazing types; bare "Glas" stays for review)
  isolierverglasung: ['Isolierglas', 'Dreifachverglasung'],
  'triple glazing': ['Dreifachverglasung'],
  'double glazing': ['Isolierglas 2-Scheiben'],
  verglasung: ['Isolierglas', 'Dreifachverglasung'],
  epdm: ['Dachbahnen EPDM'],
  dachbahn: ['Dachbahnen', 'Bitumenbahnen'],
  bitumenbahn: ['Bitumenbahnen'],
  bitumen: ['Bitumenbahnen'],
  bodenbelag: ['Fußbodenbelag'],
  parkett: ['Mehrschichtparkett', 'Massivholzparkett'],
};

/** Distinct broad material families: naming two unrelated ones in one query stays for review. */
export const MATERIAL_FAMILIES: ReadonlyArray<{ id: string; words: readonly string[] }> = [
  { id: 'concrete', words: ['beton', 'concrete', 'calcestruzzo', 'ortbeton', 'transportbeton', 'stahlbeton', 'porenbeton'] },
  { id: 'timber', words: ['holz', 'wood', 'timber', 'bois', 'legno', 'hout', 'glulam', 'brettschichtholz', 'konstruktionsvollholz', 'brettsperrholz', 'sperrholz', 'plywood', 'mdf', 'spanplatte', 'parkett'] },
  { id: 'metal', words: ['stahl', 'steel', 'acier', 'acciaio', 'staal', 'aluminium', 'aluminum', 'kupfer', 'copper', 'zink', 'zinc', 'edelstahl'] },
  { id: 'insulation', words: ['daemmung', 'waermedaemmung', 'insulation', 'isolation', 'isolamento', 'isolatie', 'mineralwolle', 'steinwolle', 'glaswolle', 'eps', 'xps', 'schaumglas', 'zellulose'] },
  { id: 'masonry', words: ['ziegel', 'mauerziegel', 'backstein', 'brick', 'kalksandstein', 'sandlime', 'mauerwerk', 'masonry', 'maconnerie', 'muratura'] },
  { id: 'gypsum', words: ['gips', 'gypsum', 'gipskarton', 'gipskartonplatte', 'gipsbauplatte', 'gipsputz', 'plasterboard', 'rigips'] },
  { id: 'glass', words: ['glas', 'glass', 'verre', 'vetro', 'glazing', 'verglasung', 'isolierglas', 'dreifachverglasung'] },
  { id: 'membrane', words: ['epdm', 'bitumen', 'bitumenbahn', 'pvc'] },
];

export const ALLOWED_FAMILY_COMBO = new Set([
  'concrete+metal',
  'insulation+timber',
  'glass+insulation',
  'insulation+masonry',
]);

export const NON_ARCHITECTURAL_GROUPS = new Set(['Gebäudetechnik', 'End of Life', 'Sonstige']);
export const SERVICE_PREFIX = /^(?:pumpen von|verbrennung|nutzung\s*-|eloxieren von|transport\b)/i;
export const GRANULATE_WORD = /\b(?:granulat|schuettung|schüttung)\b/i;
export const MODIFIED_WOOD = /\b(?:acetyliert|acetylated|thermisch behandelt|thermally treated)\b/i;
export const GENERIC_PLACEHOLDERS = new Set([
  'solid', 'default', 'generic', 'material', 'standard', 'normal', 'basic', 'unknown', 'none', 'unnamed',
  'fill', 'gradient', 'radial', 'hatch', 'virtual', 'white', 'black', 'grey', 'gray', 'layer', 'surface',
]);

/** Finished building components/assemblies that a bare material name must never auto-assign to. */
export const FINISHED_COMPONENT_WORDS =
  /\b(?:blendrahmen|fluegelrahmen|fenster|window|tuer|door|pfosten|riegel|vorhangfassade|curtain\s*wall|dachfenster|schmiedebauteil|glasbaustein|glasvlies|glasarmierungsgitter|moebel|armatur|leuchte|rollladen|sonnenschutz|terrassendiele|wpc)\b/i;
export const GLAZING_QUERY_WORDS =
  /\b(?:verglasung|isolierglas|dreifachverglasung|zweifachverglasung|glazing|vitrage|vetratura|floatglas|flachglas|sicherheitsglas|vsg|esg)\b/i;

/** Broad generic material categories with >4x internal GWP spread: stay for review unless specified. */
const BARE_INSULATION = new Set(['daemmung', 'waermedaemmung', 'daemmstoff', 'insulation', 'isolation', 'isolamento', 'isolatie']);
const BARE_MASONRY = new Set(['mauerwerk', 'masonry', 'maconnerie', 'muratura']);
const BARE_GLASS = new Set(['glas', 'glass', 'verre', 'vetro']);
const SPECIFIC_LEICHTBETON = /\b(?:naturbims|bims|blaehton|porenbeton|klb|ytong|hebel|hohlblock|vollblock|vollstein|klimaver|p2|p4)\b/i;

/** Authored names requesting reinforced concrete (steel rebar included). */
const REINFORCED_CONCRETE_QUERY =
  /\b(?:stahlbeton|beton\s+arme|reinforced\s+concrete|calcestruzzo\s+armato|bewehrter?\s+beton|beton\s+mit\s+bewehrung)\b/i;
const UNREINFORCED_ENTRY = /\b(?:unbewehrt|ohne\s+bewehrung|unreinforced|without\s+reinforcement)\b/i;
const REINFORCED_ENTRY = /\b(?:stahlbeton|bewehrt|reinforced|mit\s+bewehrung|armiert)\b/i;

export function isFinishedComponentEntry(material: LcaMaterial): boolean {
  const combined = folded(`${material.name.de} ${material.name.en ?? ''}`);
  return material.group.de === COMPONENT_GROUP || FINISHED_COMPONENT_WORDS.test(combined);
}

export function isBareAmbiguousCategory(words: readonly string[], cleanedFolded: string): boolean {
  if (words.length === 0) return true;
  if (words.every((w) => BARE_INSULATION.has(w))) return true;
  if (words.every((w) => BARE_MASONRY.has(w))) return true;
  if (words.every((w) => BARE_GLASS.has(w))) return true;
  if (/\bleichtbeton\b/i.test(cleanedFolded) && !SPECIFIC_LEICHTBETON.test(cleanedFolded)) return true;
  return false;
}

/**
 * Whether `materialName` asks for reinforced concrete (`Stahlbeton`, `Reinforced concrete`,
 * `Béton armé`, `Calcestruzzo armato`) while `material` is an unreinforced concrete entry
 * (so reinforcing steel is not included in the factor).
 */
export function isUnreinforcedForReinforcedConcrete(materialName: string, material: LcaMaterial): boolean {
  const q = folded(lexicalName(normalized(materialName)));
  if (!REINFORCED_CONCRETE_QUERY.test(q)) return false;
  const entry = folded(`${material.name.de} ${material.name.en ?? ''} ${material.name.fr}`);
  if (UNREINFORCED_ENTRY.test(entry)) return true;
  return !REINFORCED_ENTRY.test(entry);
}
