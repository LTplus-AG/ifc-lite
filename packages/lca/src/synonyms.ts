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
// Rocks KBOB has no generic entry for. Alone they name no entry, so the
// lexical matcher admits only entries of their family (NO_ENTRY_FAMILY)
// rather than let the other words pick a product (`Granite façade`).
const STONES = ['granite', 'granit', 'natural stone', 'pierre naturelle'];
const SAND_LIMES = ['sand lime', 'sandlime', 'calcium silicate', 'silico calcaire'];
/** Both orders of each stem with each form word (`sand lime brick`, `brick sand lime`), and any keys `as is`. */
const paired = (stems: readonly string[], forms: readonly string[], terms: readonly string[], asIs: readonly string[] = []) =>
  Object.fromEntries([...stems.flatMap((s) => forms.flatMap((f) => [`${s} ${f}`, `${f} ${s}`])), ...asIs].map((key) => [key, terms]));
// Sand-lime and calcium silicate masonry units are Kalksandstein (`stone_sand-lime`).
const SAND_LIME_UNITS = paired(
  SAND_LIMES,
  ['brick', 'bricks', 'brickwork', 'block', 'blocks', 'blockwork', 'stone', 'stones', 'brique', 'briques', 'bloc', 'blocs'],
  ['Kalksandstein'],
);
// Their masonry is Kalksandstein too, unless the rest names another material (`Sand lime masonry Steinwolle`).
const SAND_LIME_MASONRY = paired(SAND_LIMES, ['masonry', 'mauerwerk', 'maconnerie'], ['Kalksandstein']);
// A slab, tile or paving of a rock is KBOB's natural stone slab (`Granite tiles`).
const STONE_SLABS = paired(
  STONES,
  ['slab', 'slabs', 'tile', 'tiles', 'paving', 'pavers', 'cladding', 'floor', 'flooring', 'platte', 'platten', 'dalle', 'dalles', 'plaque', 'plaques', 'carrelage', 'revetement', 'pave', 'paves', 'bodenbelag', 'belag'],
  ['Natursteinplatte'],
  // German writes it as one word (`Granitplatte`, which `platte` alone ranks as OSB); French joins it (`dalles en pierre naturelle`).
  ['granitplatte', 'granitplatten', 'granitfliese', 'granitfliesen', ...['dalle', 'dalles', 'plaque', 'plaques', 'carrelage', 'revetement']
    .flatMap((form) => STONES.flatMap((stone) => [`${form} en ${stone}`, `${form} de ${stone}`]))],
);
export const isStoneSlabKey = (key: string) => Object.hasOwn(STONE_SLABS, key);
const STONE_WORKTOPS = paired(STONES, ['worktop', 'countertop', 'arbeitsplatte', 'plan de travail'], ['Arbeitsplatte Naturstein'], ['granitarbeitsplatte']);
/** The word KBOB names a no-entry key's material by: beside it the key is a gloss (`Natursteinplatte (granite)`). */
export const NO_ENTRY_FAMILY: Readonly<Record<string, string>> = Object.fromEntries([
  ...STONES.map((key) => [key, 'naturstein']),
  ...SAND_LIMES.map((key) => [key, 'kalksandstein']),
]);
const NO_ENTRY = Object.fromEntries(Object.keys(NO_ENTRY_FAMILY).map((key) => [key, []]));
/** KBOB's masonry units (Mauersteine), by code prefix as hints.ts reads groups. */
export const MASONRY_GROUP = '02.';
/**
 * Keys that name a product only when the rest of the name names no other
 * material (`Sand lime brick Steinwolle`, `MDF Sand`) and no binder
 * (`Sandlime blocks thin bed mortar`, `Adhesive for wood MDF`).
 */
export const DECISIVE_KEYS = new Set(
  [SAND_LIME_UNITS, SAND_LIME_MASONRY, STONE_SLABS, STONE_WORKTOPS].flatMap((keys) => Object.keys(keys)).concat('mdf'),
);
/** A stone's name, wherever it stands, alone or heading a compound (`Granit`, `natural-stone`, `Granitplatte`, `Natursteinplatte`). */
export const STONE_WORDS = /(?<!\p{L})(?:granit\p{L}*|naturstein\p{L}*|natural[^\p{L}\p{N}]+stone|pierre[^\p{L}\p{N}]+naturelle)(?!\p{L})/giu;
/**
 * Folded words of a product that only looks like stone, alone or anywhere in a compound (`Granitoptik`, `Feinsteinzeugbelag`), as regex
 * sources, each a self-contained alternative: quartzite is a stone and `druckfest` a property, no quartz or print look (hosted Claude on
 * 951ac2560b).
 */
export const IMITATIONS = ['dekor', 'decor', 'look', 'effect', 'effekt', 'optik', 'imitat', 'simulat', 'nachbild', 'faux', 'effet', 'aspect', 'facon', 'laminat', 'schichtstoff', 'resin', 'vinyl', 'ceram', 'keramik', 'steinzeug', 'porcelain', 'porzellan', 'stoneware', 'kunstharz', 'kunststein', 'melamin', 'komposit', 'composite', 'quart?z(?!it|haltig)', 'engineered', 'mineralwerkstoff', 'acryl', 'solid surface', 'sinter', 'agglomer', 'corian', 'dekton', 'silestone', 'druck(?!fest|bestaendig|stabil)', 'print', 'folie'];
/** Look words too short to find inside a compound (`Dachplatte`), so only at a word's start (`HPLplatte`). */
export const IMITATION_WORDS = ['hpl'];
/** Folded binder words (en, fr), whole or plural: not `rendering`, `schallabsorbierender` or `collee`. */
export const BINDERS = ['mortar', 'render', 'adhesive', 'plaster', 'glue', 'grout', 'sealer', 'sealant', 'sealing', 'compound', 'mastic', 'grouting', 'joint', 'jointing', 'waterproofing', 'impregnation', 'primer', 'coating', 'mortier', 'enduit', 'colle', 'crepi', 'impermeabilisant', 'hydrofugeant', 'primaire', 'etancheite', 'impregnator', 'repellent', 'caulk', 'caulking', 'adhesif'];
/** Folded German binders anywhere in a compound (`duennbettmoertelmischung`, `fugenversiegelung`), not one without it (`moertelfrei`). */
export const BINDER_STEMS = [
  'moertel', 'kleber', 'versiegelung', 'dichtmasse', 'dichtstoff', 'dichtmittel', 'silikon', 'fugenmasse', 'fugenfuell', 'anstrich',
  // Nouns only: a treated unit (`beschichtet`, `grundiert`, `gespachtelt`) is still the unit.
  'impraegnierung', 'impraegniermittel', 'impraegnat', 'impraegnieroel', 'grundierung', 'grundiermittel', 'grundierfarbe', 'beschichtung', 'abdichtung',
  'spachtelmasse', 'spachtelung', 'fugendicht', 'fugensand', 'fugenband', 'kitt', 'lasur', 'impraegniergrund', 'impraegnierfarbe', 'abdichtband',
];
/** Binders only as a whole word: `Fuge` is the filler, `Dehnfuge` or `Fugenbild` the layout. */
export const BINDER_WORDS = ['fuge', 'fugen'];
/** Folded German binders, alone or heading a compound (`kalkputz`, `holzleim`, `feinspachtel`). */
export const BINDER_HEADS = ['putz', 'leim', 'spachtel'];
/** Floor, roof and ceiling places; beside a worktop, a second form ({@link contradicts}). */
const NOT_WORKTOP = new Set(['floor', 'floors', 'boden', 'boeden', 'sol', 'plancher', 'roof', 'roofs', 'dach', 'toiture', 'ceiling', 'ceilings', 'decke',
  'decken', 'plafond']);

/**
 * Folded words that may stand beside any decisive key, with its family's
 * {@link formsOf}: a finish, laying, colour, size or position, and connectives. Any other word leaves
 * the pick to the user, so a material, binder or look the lists never named
 * cannot slip through (`Sand lime brick stoneware`, `Cement backer board for granite tiles`).
 */
/** Rough or textured stone finishes: a qualifier beside MDF or sand-lime (`MDF brut`), another slab beside stone ({@link contradicts}). */
const STONE_FINISHES = new Set(['raw', 'roh', 'brut', 'rough', 'split', 'gespalten', 'flamed', 'geflammt', 'flamme', 'gestockt', 'boucharde',
  'bush', 'hammered', 'tumbled', 'leathered', 'rau', 'sandblasted', 'gestrahlt', 'textured', 'strukturiert']);
export const QUALIFIERS = new Set([
  'facade', 'fassade', 'wall', 'walls', 'wand', 'mauer', 'mur', 'murs', ...NOT_WORKTOP,
  // Finish; not one that names a KBOB variant (polished 11.017, cut 11.016), which only the entry's own name allows (Opus on 71ce31fac4)
  'honed', 'geschliffen', 'adouci', 'brushed', 'gebuerstet', 'brosse', ...STONE_FINISHES,
  'natur', 'natural', 'naturel',
  'naturelle', 'matt', 'matte', 'satin', 'smooth', 'glatt',
  // Laid
  'collee', 'collees', 'pose', 'posee', 'posees', 'verlegt', 'geklebt', 'gemauert', 'vermoertelt', 'verfugt', 'laid', 'glued', 'bedded',
  // Colour
  'hellgrau', 'dunkelgrau', 'mittelgrau', 'nero', 'bianco', 'grigio', 'elfenbein', 'sandfarben',
  'white', 'weiss', 'blanc', 'blanche', 'grey', 'gray', 'grau', 'gris', 'grise', 'black', 'schwarz', 'noir', 'noire', 'red', 'rot', 'rouge',
  'beige', 'brown', 'braun', 'brun', 'green', 'gruen', 'vert', 'verte', 'blue', 'blau', 'bleu', 'yellow', 'gelb', 'jaune', 'light', 'hell',
  'clair', 'claire', 'dark', 'dunkel', 'fonce', 'foncee', 'anthracite', 'anthrazit', 'cream', 'creme',
  // Size and position
  'thick', 'dick', 'epais', 'epaisse', 'thin', 'duenn', 'mince', 'large', 'gross', 'grand', 'grande', 'small', 'klein', 'petit', 'petite', 'fine', 'fin',
  'fein', 'coarse', 'grob', 'massive', 'massiv', 'massif', 'solid', 'voll', 'hollow', 'hohl', 'load', 'bearing', 'tragend', 'tragende',
  'porteur', 'porteuse', 'interior', 'exterior', 'internal', 'external', 'innen', 'aussen', 'interieur', 'interieure', 'exterieur',
  'exterieure', 'standard', 'format', 'normal', 'wide', 'breit', 'narrow', 'schmal', 'long', 'lang', 'short', 'kurz', 'high', 'hoch', 'low',
  'heavy', 'schwer', 'leicht', 'lightweight',
  // Stone finishes; qualifiers, never the form a stem must name (Opus on 8f0b696101)
  'antik', 'satiniert', 'feingeschliffen',
  'kalibriert', 'gefast', 'chamfered', 'rutschfest', 'antiderapant', 'anti', 'slip', 'rectifie', 'rectifiee',
  // Status, type, dimension nouns and places (Opus on 8f0b696101)
  'neu', 'new', 'bestehend', 'bestand', 'existing', 'existant', 'abbruch', 'demolition', 'typ', 'type', 'variante', 'generic', 'default', 'dicke',
  'staerke', 'epaisseur', 'thickness', 'breite', 'hoehe', 'laenge', 'grossformat', 'stk', 'stueck', 'innenwand', 'aussenwand', 'trennwand',
  'cloison', 'partition', 'partitions', 'bad', 'sockel',
  // Engineering units (`15MPa`; `kN` is a short qualifier) (Astra on 715ad158c7)
  'mpa', 'kpa', 'gpa',
  // Connectives
  'for', 'the', 'and', 'with', 'und', 'mit', 'fuer', 'aus', 'auf', 'pour', 'des', 'avec', 'les', 'aux',
]);

/** The form words a decisive key's own family may stand beside: a sand-lime unit, a stone slab or worktop, an MDF board. */
const MASONRY_FORMS = new Set([
  'brick', 'bricks', 'brickwork', 'masonrywork', 'block', 'blocks', 'blockwork', 'stone', 'stones', 'unit', 'units', 'masonry',
  'mauerwerk', 'stein', 'steine', 'planstein', 'kalksandstein', 'kalksandsteine', 'bloc', 'blocs', 'brique', 'briques', 'maconnerie',
  // Xella's sand-lime brand (`Silka Kalksandstein`) (Astra on 03964789a0); not Xella or Calsitherm, who also make insulation boards.
  'silka',
]);
const SLAB_FORMS = new Set([
  'stone', 'stones', 'stein', 'slab', 'slabs', 'tile', 'tiles', 'paving', 'paver', 'pavers', 'cladding', 'flooring', 'platte', 'platten',
  'fliese', 'fliesen', 'belag', 'bodenbelag', 'dalle', 'dalles', 'plaque', 'plaques', 'carrelage', 'revetement', 'pave', 'paves',
]);
/** `plan de travail`, a worktop only whole (`Plan de sol` is none), read as one word. */
export const WORKTOP_PHRASE = /plans?[\s-]+de[\s-]+travail/giu;
export const WORKTOP_WORD = 'plandetravail';
const WORKTOP_PRODUCTS = new Set(['worktop', 'worktops', 'countertop', 'countertops', 'arbeitsplatte', 'arbeitsplatten', WORKTOP_WORD]);
const STONE_WORKTOP_COMPOUND = /^(?:naturstein|granit|kalkstein|marmor|(?:hart)?sandstein|schiefer|basalt|gneis|quarzit|travertin)arbeitsplatten?$/;
export const isStoneWorktopCompound = (word: string) => STONE_WORKTOP_COMPOUND.test(word);
/** Recognize the authored worktop even if ranking picked a different product. */
export const conflictingWorktop = (words: readonly string[]) =>
  words.some((w) => WORKTOP_PRODUCTS.has(w) || isStoneWorktopCompound(w)) && words.some((w) => NOT_WORKTOP.has(w));
const WORKTOP_FORMS = new Set([...WORKTOP_PRODUCTS, 'kitchen', 'kueche', 'cuisine']);
const BOARD_FORMS = new Set([
  'board', 'boards', 'panel', 'panels', 'panneau', 'panneaux', 'sheet', 'sheets', 'plate', 'plates', 'platte', 'platten', 'mdfplatte', 'mdfboard',
  'cladding', 'fibre', 'fiber', 'fibres', 'faser', 'faserplatte', 'fibreboard', 'fiberboard', 'mitteldichte', 'medium', 'density', 'densite', 'moyenne',
  'lastra', 'lastre', 'pannello', 'pannelli',
]);
/** A treated or shaped board is still the board (`MDF lackiert`, `Panneau MDF hydrofuge`, `MDF Sockelleiste`) (Opus on 715ad158c7). */
const MDF_FORMS = new Set([...BOARD_FORMS, 'lackiert', 'painted', 'primed', 'furniert', 'veneered', 'melaminbeschichtet', 'beschichtet', 'grundiert',
  'feuchtebestaendig', 'hydrofuge', 'ignifuge', 'laque', 'laquee', 'paneel', 'verkleidung', 'holzwerkstoff', 'sockelleiste',
  // Opus and Astra on 03964789a0: Italian and French treatments, more uses, emission classes, through-coloured MDF.
  'laccato', 'verniciato', 'impiallacciato', 'peint', 'plaque', 'melamine', 'skirting', 'wandverkleidung', 'wandbekleidung', 'tuerblatt', 'fronten',
  'carb', 'durchgefaerbt', 'mr',
  // Board makers (`EGGER MDF Platte`) (Astra on 03964789a0)
  'egger', 'kronospan', 'swiss', 'krono', 'pfleiderer', 'finsa', 'sonae', 'arauco', 'fibraplac', 'valchromat', 'medite']);
/** The forms a decisive key's family takes (`Sand lime brick`, `Granite slab`, `MDF board`); `stone` is no MDF form. */
export function formsOf(key: string): ReadonlySet<string> {
  if (key in SAND_LIME_UNITS || key in SAND_LIME_MASONRY) return MASONRY_FORMS;
  if (isStoneSlabKey(key)) return SLAB_FORMS;
  if (key in STONE_WORKTOPS) return WORKTOP_FORMS;
  return MDF_FORMS;
}
/**
 * Whether `word` contradicts the forms: a floor, roof or ceiling beside a worktop is a second form, not a place (`Granite worktop
 * floor`, `… Decke`) (Opus on 71ce31fac4, 88a8b55094); a rough stone finish beside a slab or worktop is another slab than KBOB's
 * honed one (Opus on a28d8566f1).
 */
export const contradicts = (forms: readonly ReadonlySet<string>[], word: string) =>
  NOT_WORKTOP.has(word) && forms.includes(WORKTOP_FORMS) || STONE_FINISHES.has(word) && (forms.includes(SLAB_FORMS) || forms.includes(WORKTOP_FORMS));
/** The forms an entry's own name takes, for a pick a no-entry stem reached (`Granit Küche Arbeitsplatte`). */
export function entryForms(code: string, nameTokens: readonly string[]): ReadonlySet<string>[] {
  if (code.startsWith(MASONRY_GROUP)) return [MASONRY_FORMS];
  return [SLAB_FORMS, WORKTOP_FORMS, BOARD_FORMS].filter((f) => nameTokens.some((t) => f.has(t)));
}
/**
 * Words of a `:` wrapper part beside the key's part: Revit categories and joinery trades (`Casework:MDF board:123456`, `Möbel: MDF`)
 * (Opus on 5442a61500). With an id, a level or {@link QUALIFIERS} they are the only words such a part may hold.
 */
export const WRAPPER_WORDS = new Set(['basic', 'casework', 'furniture', 'systems', 'curtain', 'panel', 'panels', 'compound', 'model', 'models', 'specialty', 'equipment', 'millwork', 'moebel', 'innenausbau', 'ausbau', 'schreiner',
  'schreinerarbeiten', 'waende', 'mobilier', 'meuble', 'meubles', 'menuiserie', 'agencement',
  // Revit categories and families, and IFC layer functions (`Doors:MDF board`, `M_Single-Flush:MDF`, `Core:MDF board`) (Opus on 715ad158c7)
  'doors', 'tueren', 'portes', 'windows', 'fenster', 'fenetres', 'railings', 'stairs', 'columns', 'column', 'structural', 'framing', 'rectangular',
  'single', 'flush', 'wandbekleidung', 'einbaumoebel', 'structure', 'core', 'substrate', 'finish', 'layer', 'schicht', 'couche', 'bekleidung',
  'verkleidung', 'belag', 'tragschicht']);
/** A `:` part that is an id or a level (`123456`, `EG`, `1. Obergeschoss`, `Level 2`, `1er étage`, `Rez-de-chaussée`), folded. */
export const ID_OR_LEVEL = new RegExp(String.raw`^[^a-z]*$|^\W*(?:\d+\W*(?:er|e|st|nd|rd|th)?\W*)?(?:eg|og|ug|dg|kg|level|etage|(?:erd|ober|unter|dach)?geschoss|attika|niveau|storey|stockwerk|ebene|rdc|rez\W*de\W*chaussee|sous\W*sol|ground\W*floor|basement|piano\W*terra)(?:\W*(?:\d{1,3}[a-z]?|[a-z]))?\W*$`);
/** Two-letter words that say nothing beside a decisive key: units, formats and connectives, not `PU` or `PE`. */
export const SHORT_QUALIFIERS = new Set(['mm', 'cm', 'dm', 'um', 'kg', 'kn', 'ae', 'ca', 'nr', 'de', 'en', 'la', 'le', 'et', 'du', 'au', 'un', 'il', 'lo', 'di', 'da', 'of', 'in',
  'on', 'or', 'ou', 'im', 'am', 'an', 'zu', 'to']);
/** Sand-lime unit formats, beside a masonry entry only (`KS XL`, `2DF`; not `Granite tiles NF`) (Opus on 71ce31fac4). */
export const MASONRY_CODES = new Set(['nf', 'df', 'ks', 'xl']);

/**
 * The German word a foreign key's material family shares, excluded with the
 * key's terms when the key is negated: `ohne aluminum` also rules out
 * `Fensterrahmen Aluminium`, which no leaf term names.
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
};
/** The family a key's material belongs to (`holz` for `mdf`): the family's words add nothing beside the key (`MDF Platte Holz`). */
export const PHRASE_FAMILY: Readonly<Record<string, string>> = { mdf: 'holz' };

/**
 * Where a key may match. By default it starts a word, so `roofing` is no part
 * of `Fireproofing` and `reinforced concrete` none of `Unreinforced concrete`.
 * WHOLE_WORD keys also end it: they occur at the start of unrelated
 * compounds (`holz` in `Holzfenster`, `ortbeton` in `Ortbetonbohrpfahl`).
 * IN_COMPOUND keys also match inside a German compound (`bewehrung` in
 * `Stahlbetonbewehrung`). The sand-lime, stone and MDF keys are whole
 * words too, so `sand lime block` is no part of `Sand lime blockboard`.
 */
export const WHOLE_WORD = new Set(['acier', 'aluminium', 'aluminum', 'beton', 'bois', 'brick', 'epdm', 'gevel', 'glas', 'glass', 'grout', 'holz', 'hout', 'ihwg', 'kies', 'ortbeton', 'rebar', 'staal', 'stahl', 'steel', 'verre', 'wood', 'zink', ...DECISIVE_KEYS, ...Object.keys(NO_ENTRY)]);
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
 * satisfy each of them. A key with no terms names no entry: the lexical
 * matcher admits only its family's entries (NO_ENTRY_FAMILY).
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
  ...SAND_LIME_UNITS,
  ...SAND_LIME_MASONRY,
  ...STONE_SLABS,
  ...STONE_WORKTOPS,
  ...NO_ENTRY,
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
  // MDF is wood: with a wood word anywhere it is still MDF, not Brettschichtholz (`wood_mdf_plate`, `MDF Platte Holz`).
  mdf: ['Mitteldichte Faserplatte'],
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
