/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Terms spelling out an excluded abbreviation (KBOB `Polystyrol extrudiert, JACKODUR EVO`); `ohne EPS` keeps `Perlite expansée`. */
export const SPELLED_OUT: Readonly<Record<string, readonly string[]>> = { xps: ['polystyrol extrudiert', 'polystyrene extrude'], eps: ['polystyrol expandiert', 'polystyrene expanse'] };
/** Abbreviations product names glue into compounds (`XPSDämmplatte`), too short for plain containment. */
export const ABBREVIATIONS: ReadonlySet<string> = new Set(Object.keys(SPELLED_OUT));

// Alternatives shared by several authored terms.
const INSULATION = ['Glaswolle', 'Steinwolle', 'Polystyrol expandiert EPS'];
const PRESSURE_INSULATION = ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS'];
const RIGID_INSULATION = [...PRESSURE_INSULATION, 'Schaumglas'];
const SOFT_INSULATION = ['Glaswolle', 'Steinwolle', 'Weichfaserplatte'];
const TIMBER = ['Massivholz', 'Konstruktionsvollholz', 'Brettschichtholz'];
const GLASS = ['Isolierverglasung'];
const PLASTERBOARD = ['Gipskartonplatte', 'Gipsfaserplatte'];
const PRECAST = ['Betonfertigteil'];
const ALUMINIUM = ['Aluminiumblech', 'Aluminiumprofil'];
// Sand-lime and calcium silicate are Kalksandstein only as masonry; as mortar, render or board they are not.
const SAND_LIME_UNITS = ['sand lime', 'sandlime', 'calcium silicate'].flatMap((k) => ['brick', 'bricks', 'brickwork', 'block', 'blocks', 'blockwork', 'masonry'].map((use) => `${k} ${use}`));
// `stone_sand-lime`: the stone is the masonry unit.
const SAND_LIME_ALL = [...SAND_LIME_UNITS, 'stone sand lime', 'sand lime stone', 'sand lime stones'];
const BINDERS = ['mortar', 'mortars', 'render', 'renders', 'adhesive', 'adhesives', 'plaster', 'plasters', 'moertel', 'putz', 'kleber', 'mortier', 'enduit', 'colle'];
const SAND_LIME_MASONRY = Object.fromEntries([
  ...SAND_LIME_ALL.map((key) => [key, ['Kalksandstein']]),
  // What the units are laid or finished with is no unit (`Sandlime blocks mortar`): no KBOB term, so unassigned.
  ...SAND_LIME_ALL.flatMap((unit) => BINDERS.map((binder) => [`${unit} ${binder}`, []])),
]);
// MDF is wood: beside a wood word it is still MDF, not Brettschichtholz (`wood_mdf_plate`).
const WOOD_MDF = Object.fromEntries(['wood', 'bois', 'holz'].flatMap((w) => [`${w} mdf`, `mdf ${w}`]).map((key) => [key, ['Mitteldichte Faserplatte']]));
/** No KBOB term: masonry of a stone KBOB lacks, so the name stays unassigned (`stone_granite_masonry`, `White granite masonry`). */
const STONE_MASONRY = Object.fromEntries(['granite', 'natural stone'].map((stone) => [`${stone} masonry`, []]));

/**
 * The German word a foreign key's material family shares, excluded with the
 * key's terms when the key is negated: `ohne aluminum` also rules out
 * `Fensterrahmen Aluminium`, which no leaf term names. A phrase key that
 * swallows a family word keeps its family, so a name negating it stays unclear
 * (`Wood MDF ohne Holz`), and negating the phrase rules out the family too.
 */
export const FAMILY: Readonly<Record<string, string>> = {
  aluminum: 'aluminium',
  steel: 'stahl',
  acier: 'stahl',
  staal: 'stahl',
  wood: 'holz',
  timber: 'holz',
  lumber: 'holz',
  bois: 'holz',
  hout: 'holz',
  glass: 'glas',
  verre: 'glas',
  concrete: 'beton',
  ...Object.fromEntries(Object.keys(WOOD_MDF).map((key) => [key, 'holz'])),
};

/**
 * Where a key may match. By default it starts a word, so `roofing` is no part
 * of `Fireproofing` and `reinforced concrete` none of `Unreinforced concrete`.
 * WHOLE_WORD keys also end it: they occur at the start of unrelated
 * compounds (`holz` in `Holzfenster`, `ortbeton` in `Ortbetonbohrpfahl`).
 * IN_COMPOUND keys also match inside a German compound (`bewehrung` in
 * `Stahlbetonbewehrung`). The sand-lime, stone masonry and wood MDF phrase
 * keys are whole words too, so `sand lime block` is no part of `Sand lime
 * blockboard`.
 */
export const WHOLE_WORD = new Set(['acier', 'aluminium', 'aluminum', 'beton', 'bois', 'brick', 'epdm', 'gevel', 'glas', 'glass', 'grout', 'holz', 'hout', 'ihwg', 'kies', 'ortbeton', 'rebar', 'staal', 'stahl', 'steel', 'verre', 'wood', 'zink', ...Object.keys(SAND_LIME_MASONRY), ...Object.keys(STONE_MASONRY), ...Object.keys(WOOD_MDF)]);
export const IN_COMPOUND = new Set(['bewehrung', 'bitumen', 'bitumenbahn', 'gipsplatte', 'isolierung', 'mineralwolle', 'stahlbeton', 'waermedaemmung']);

/**
 * Whole words that imply as an {@link IMPLIES} key does: `Ortbeton - bewehrt`
 * and `Armierter Beton` have rebar. Only the word itself counts, so
 * `unbewehrt`, `unarmiert` and `unreinforced` imply nothing.
 */
export const IMPLIED_BY_WORD: ReadonlyMap<string, readonly string[]> = new Map(
  ['bewehrt', 'armiert', 'stahlbewehrt', 'stahlarmiert'].flatMap((stem) => ['', 'e', 'er', 'es', 'em', 'en'].map((end) => stem + end)).concat('reinforced').map((w) => [w, ['armierungsstahl']]),
);

const CANCELLING = new Set(['nicht', 'un', 'non', 'not', 'fibre', 'fiber', 'fibres', 'fibers', 'fiberglass', 'fibreglass', 'textil', 'textile', 'gfk', 'cfk', 'frp', 'gfrp', 'cfrp']);

/**
 * A word before an {@link IMPLIED_BY_WORD} word that cancels it: a denial
 * (`nicht bewehrt`, `un-bewehrt`, `non-reinforced`) or a fibre (`Fibre-reinforced`,
 * `Glasfaser bewehrt`, `GFK-bewehrt`, `Glasvlies-armiert`, `Gewebe-armiert`), which is no rebar;
 * `Stahlgewebe`, `Baustahlgewebe` and `Drahtgewebe` are, while `Stahlfaser` is not. `Low-carbon reinforced` keeps its rebar.
 */
export const cancelsImplied = (before: string | undefined): boolean =>
  before !== undefined && (CANCELLING.has(before) || FIBRE.test(before) || (FABRIC.test(before) && !STEEL.test(before)));
const FIBRE = /fasern?$/;
const FABRIC = /(?:vlies|gewebe)$/;
const STEEL = /stahl|draht/;

/**
 * Terms a negated key also rules out, beyond those it ranks: `ohne Bitumenbahn`
 * excludes the elastomer bitumen products, which a plain `Bitumenbahn` must
 * not rank over the generic entry. `ohne Bitumen` needs none: the word itself
 * ends `Elastomerbitumen`.
 */
export const ALSO_EXCLUDES: Readonly<Record<string, readonly string[]>> = { bitumenbahn: ['Elastomerbitumen-Dichtungsbahn'] };

/**
 * Words a key affirms beyond its terms. Reinforced concrete has rebar, which
 * KBOB books as its own entry: `Hochbaubeton (ohne Bewehrung)` is listed for
 * it but never assigned.
 */
const REINFORCED_CONCRETE = ['reinforced concrete', 'concrete with reinforcement', 'stahlbeton', 'beton mit bewehrung', 'bewehrter beton', 'beton bewehrt', 'ortbeton bewehrt'];
// A key with an implying word (`beton bewehrt`) leaves it to that word, which a denial or a fibre can cancel (`GFK-bewehrter Beton`).
export const IMPLIES: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  REINFORCED_CONCRETE.filter((key) => !key.split(' ').some((w) => IMPLIED_BY_WORD.has(w))).map((key) => [key, ['armierungsstahl']]),
);

/**
 * Authored terms (folded) to the German KBOB 9.0 names they imply. The
 * terms of one key are alternatives; a name that hits several keys should
 * satisfy each of them. A key with no terms names a material KBOB lacks:
 * it takes its words and implies nothing, so the name stays unassigned.
 */
export const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Dutch
  staal: ['Stahlprofil'],
  prefab: PRECAST,
  prefabbeton: PRECAST,
  isolatie: INSULATION,
  gevel: ['Fassadenplatte'],
  ihwg: ['Hochbaubeton'],
  hout: TIMBER,
  // English
  concrete: ['Hochbaubeton'],
  'cast in situ': ['Hochbaubeton'],
  steel: ['Stahlprofil'],
  rebar: ['Armierungsstahl'],
  'steel rebar': ['Armierungsstahl'],
  'reinforcing steel': ['Armierungsstahl'],
  'rebar steel': ['Armierungsstahl'],
  'steel reinforcement': ['Armierungsstahl'],
  'reinforcement steel': ['Armierungsstahl'],
  insulation: INSULATION,
  'rigid insulation': PRESSURE_INSULATION,
  'semi-rigid insulation': ['Glaswolle', 'Steinwolle'],
  'thermal barriers': INSULATION,
  masonry: ['Backstein', 'Kalksandstein', 'Zementstein'],
  brick: ['Backstein'],
  ...SAND_LIME_MASONRY,
  ...STONE_MASONRY,
  'concrete block': ['Zementstein'],
  plasterboard: ['Gipskartonplatte'],
  plywood: ['Sperrholz', 'Furniersperrholz'],
  'dimensional lumber': ['Konstruktionsvollholz', 'Brettschichtholz'],
  lumber: ['Konstruktionsvollholz'],
  timber: TIMBER,
  wood: TIMBER,
  'wood flooring': ['Parkett'],
  sheathing: ['Sperrholz', 'OSB Platte'],
  epdm: ['Dichtungsbahn Gummi EPDM'],
  roofing: ['Dichtungsbahn'],
  'ceramic tile': ['Keramik Steinzeugplatte'],
  glass: GLASS,
  aluminum: ALUMINIUM,
  grout: ['Einbettmoertel mineralisch'],
  // French
  acier: ['Stahlprofil'],
  bois: TIMBER,
  ...WOOD_MDF,
  verre: GLASS,
  // German generic to KBOB specific
  beton: ['Hochbaubeton'],
  stahl: ['Stahlprofil', 'Stahlblech'],
  bewehrung: ['Armierungsstahl'],
  bewehrungsstahl: ['Armierungsstahl'],
  bewehrungsstaehle: ['Armierungsstahl'],
  bewehrungseisen: ['Armierungsstahl'],
  holz: TIMBER,
  glas: GLASS,
  'waermedaemmung druckfest': PRESSURE_INSULATION,
  'waermedaemmung weich': SOFT_INSULATION,
  'waermedaemmung hart': RIGID_INSULATION,
  waermedaemmung: INSULATION,
  'daemmung hart': RIGID_INSULATION,
  'daemmung weich': SOFT_INSULATION,
  'isolierung hart': PRESSURE_INSULATION,
  isolierung: INSULATION,
  mineralwolle: ['Glaswolle', 'Steinwolle'],
  // Wood-fibre insulation is a soft fibre board, not a window frame or door that shares `holz`.
  holzfaserdaemm: ['Weichfaserplatte'],
  ortbeton: ['Hochbaubeton'],
  leichtbeton: ['Porenbetonstein', 'Leichtzementstein'],
  trockenbau: PLASTERBOARD,
  rigips: ['Gipskartonplatte'],
  gipsplatte: ['Gipskartonplatte'],
  naturstein: ['Natursteinplatte', 'Kalksteinplatte', 'Hartsandsteinplatte'],
  edelstahl: ['Chromnickelstahlblech', 'Chromstahlblech'],
  // The sheet, ahead of the sinks and worktops named after it.
  chromstahl: ['Chromstahlblech'],
  zink: ['Titanzinkblech'],
  aluminium: ALUMINIUM,
  vorfabriziert: PRECAST,
  fertigbeton: PRECAST,
  kies: ['Rundkies', 'Kies gebrochen'],
  bitumen: ['Dichtungsbahn bituminös'],
  bitumenbahn: ['Dichtungsbahn bituminös'],
  // Reinforced concrete is concrete; its rebar is a separate KBOB entry (IMPLIES).
  ...Object.fromEntries(REINFORCED_CONCRETE.map((key) => [key, ['Hochbaubeton']])),
};
