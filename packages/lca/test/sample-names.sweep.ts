/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stem x modifier names around #13669 and #13691, in en/de/fr and both orders.
 * fixtures/sample-names-main.json holds what main's `matchMaterials` assigns
 * each name on fixtures/synthetic-matcher.json (`null`: unassigned), and
 * {@link allowedChange} how this branch may move a name. A later change that
 * moves a name rebuilds the baseline with scripts/sample-names-baseline.mjs
 * and replaces allowedChange with its own rule.
 */

import type { LcaDataset, matchMaterials } from '../src/index.js';

const SAND_LIME_STEMS = ['Sand lime', 'Sandlime', 'Calcium silicate'];
const STEMS = ['Granite', 'Natural stone', ...SAND_LIME_STEMS, 'Granit', 'Naturstein', 'Kalksandstein', 'Pierre naturelle', 'Silico-calcaire', 'MDF', 'Wood', 'Holz', 'Bois'];
const MODIFIERS = [
  'plate', 'block', 'blocks', 'profile', 'façade', 'facade', 'roof', 'element', 'fibre', 'ballast', 'composite', 'White', 'wall', 'units', 'dust', 'terrazzo', 'panel', 'board', 'sheet', 'beam', 'column', 'foundation', 'kerb', 'step', 'stairs', 'window sill', 'coping', 'veneer', 'finish', 'polished', 'honed', 'grey', '30mm', '20 mm', 'bed', 'fill', 'gravel', 'aggregate', 'sand', 'powder', 'chips', 'concrete', 'cement', 'mortar', 'render', 'plaster', 'plasterboard', 'insulation', 'steel', 'glass', 'wood', 'slab', 'slabs', 'tile', 'tiles', 'paving', 'pavers', 'pavers jointing sand', 'pavers bedding sand', 'pavers bedding mortar', 'pavers sealer', 'tile adhesive', 'paving sand', 'cladding', 'floor', 'flooring', 'floorboards', 'brick', 'bricks', 'brickwork', 'masonry', 'stone', 'stones', 'blockwork', 'brickwork', 'masonrywork', 'blockboard', 'sealer', 'grout', 'adhesive', 'worktop', 'countertop', 'stoneware tiles', 'plate 15mm', 'sand steel', 'frame', 'door', 'window', 'parquet', 'fibre board', 'brick mortar', 'blocks mortar', 'blocks mortar bed', 'brick render', 'blocks adhesive', 'brick plaster', 'brick Mörtel', 'brick mortier', 'stone mortar', 'brick wall', 'masonry mortar', 'masonry wall', 'masonry Platte', 'masonry mur', 'masonry revêtement', 'masonry panneau', 'masonry façade', 'masonrywork', 'MDF board', 'MDFplatte', 'MDF ohne Holz', 'Holzfenster',
  'Platte', 'Fassade', 'Kalk', 'Stein', 'Mauerwerk', 'Mauerstein', 'Stahl', 'Beton', 'Holz', 'Glas', 'Sand', 'Kies', 'Mörtel', 'Putz', 'Fliesen', 'Bodenbelag', 'Pflaster', 'Dach', 'Wand', 'Arbeitsplatte', 'Gipskarton', 'Dämmung', 'Splitt', 'Schotter', 'Fenster', 'Tür', 'Rahmen', 'Spanplatte', 'Faserplatte', 'ohne Mörtel',
  'revêtement', 'dalle', 'dalles', 'carrelage', 'pavé', 'mur', 'toiture', 'façade ventilée', 'mortier', 'enduit', 'sable', 'gravier', 'acier', 'verre', 'bois', 'béton', 'brique', 'maçonnerie', 'plan de travail', 'panneau', 'plaque', 'composite bois', 'composite de bois', 'fenêtre', 'porte', 'cadre',
];

/** Astra's round-5 sweep on #13679: 183 en/de/fr modifiers, with units, binders and wood MDF phrases in between. */
const ASTRA_MODIFIERS = [
  ...'white grey black natural light coarse fine red façade facade fibre fiber veneer panel plate wall floor roof sheet cladding insulation frame door beam sill tile board mortar mortars render renders adhesive adhesives plaster plasters bedding glue paint cement limestone concrete sand stone brick brickwork bricks block blocks blockwork masonry blockboard masonrywork plasterboard grout filler mesh reinforcement jointing timber wood steel aluminium glass wool bricklayer mortarboard plywood MDF MDFboard stoneware dust lime coating'.split(' '),
  ...'weiß grau weiss grün fein grob Wand Dach Fassade Platte Boden Holz Stahl Beton Kalk Gips Gewebe Mörtel Moertel Putz Putze Kleber Klebemörtel Fliesenkleber Zementmörtel Dämmung Stein Steine Mauerwerk Sand Kies Steinwolle Dämmplatte Holzfenster Gipsplatte Faserplatte MDFplatte Spanplatte Fliesen Belag Fenster Tür Rahmen Schalung Glas Anstrich Faser Leim Gipsputz'.split(' '),
  ...'blanc gris rouge fin épais panneau plaque revêtement mur façade toiture dalle plancher porte fenêtre enduit enduits mortier mortiers colle colles ciment fibre bois béton sable verre pierre acier brique briques isolation résine chaux peinture carrelage plâtre maçonnerie bloc blocs contreplaqué placage isolant crépi joint'.split(' '),
  ...'without_wood without_timber ohne_Holz sans_bois without_MDF without_mortar ohne_Mörtel sans_mortier without_sand MDF_Holz MDF_bois MDF_wood insulation_board fire_board wall_panel roofing_felt adhesive_mortar with_mortar'.split(' '),
].map((m) => m.replace('_', ' '));
const ASTRA_EXTRA = ['Sandlime blocks mortar white', 'Sandlime blocks mortar façade', 'Sandlime blocks mortar fibre', 'sand lime render white', 'Kalksandstein Putz Fassade', 'calcium silicate plaster fibre'];
const ASTRA_BINDERS = ['mortar', 'render', 'adhesive', 'plaster', 'Mörtel', 'Putz', 'Kleber', 'mortier', 'enduit', 'colle'];
const ASTRA_WORDS = ['white', 'façade', 'fibre', 'Wand', 'Platte', 'mur', 'revêtement', 'panneau', 'Fassade', 'concrete', 'Holz', 'steel'];

function astraNames(): string[] {
  const mods = [...new Set(ASTRA_MODIFIERS)];
  const out = [...ASTRA_EXTRA, ...STEMS.flatMap((s) => mods.map((m) => `${s} ${m}`)), ...STEMS.flatMap((s) => mods.map((m) => `${m} ${s}`))];
  for (const s of SAND_LIME_STEMS) {
    for (const unit of ['brick', 'blocks', 'masonry', 'stone']) {
      for (const m of mods) out.push(`${s} ${unit} ${m}`, `${s} ${m} ${unit}`, `${m} ${s} ${unit}`);
      for (const binder of ASTRA_BINDERS) for (const word of ASTRA_WORDS) out.push(`${s} ${unit} ${binder} ${word}`);
    }
  }
  // Opus on 8f0b696101: a stem beside its family's own word, then a third word.
  for (const [stems, family] of [[['Granite', 'Granit', 'Natural stone', 'Pierre naturelle'], 'Naturstein'], [[...SAND_LIME_STEMS, 'Silico-calcaire'], 'Kalksandstein']] as const) {
    for (const s of stems) for (const m of mods) out.push(`${s} ${family} ${m}`, `${family} ${s} ${m}`);
  }
  for (const w of ['wood', 'Holz', 'bois']) for (const phrase of [`${w} MDF`, `MDF ${w}`]) for (const m of mods) out.push(`${phrase} ${m}`, `${m} ${phrase}`);
  return out;
}

/**
 * The characters a decisive pick may hold, after NFKC with every dash a hyphen: the matcher's closed set (clean.ts), copied so the
 * oracle runs against any matcher; a drift shows as sweep or oracle-list failures (Central on a28d8566f1).
 */
const CLOSED_SET = String.raw`\x20-\x7e\täöüßẞÄÖÜàâæçéèêëîïôœùûÿÀÂÆÇÉÈÊËÎÏÔŒÙÛŸáíóúìòñÑåøÅØÁÍÓÚÌÒλμʹʼ‘’“”„«»°×·±®≤≥⁄`;
const OUTSIDE = new RegExp(`[^${CLOSED_SET}]`, 'u');

/** Revit `Category:Type:id` names, with a material in a wrapper part or none (Opus on a28d8566f1). */
const WRAPPED_TYPES = ['MDF board', 'MDF', 'MDF Platte', 'Sand lime brick 175', 'Kalksandstein', 'Granite slab', 'Granitplatte', 'Granite worktop', 'Plan de travail en granit', 'MDF Platte Beton', 'Sand lime brick mortar'];
const WRAPPED = WRAPPED_TYPES.flatMap((t) => [
  ...['Basic Wall', 'Casework', 'Furniture', 'Möbel', 'Generic Models', 'Curtain Panel', 'EG', 'Étage B', 'Level 2'].flatMap((c) => [`${c}:${t}:123456`, `${c}:${t}`]),
  `Beton:${t}`, `${t}:PVC`, `${t}: mit Glas`, `Stahl:${t}:349051`,
  // Opus on 5442a61500: English and compound materials in a wrapper part.
  `${t}:Marble`, `Plastic:${t}:123456`, `${t}:Kupfer`, `${t}:Marmorplatte`, `${t}:Oak`, `Basic Wall:${t}:Limestone`,
]);
/**
 * Names a BIM author types (Opus and Astra on 715ad158c7): spelled-out levels, Revit categories and families, IFC `Material:Layer`,
 * type marks, MDF treatments and uses, Italian boards, engineering units, trademark signs.
 */
const REALISTIC_TYPES = ['MDF board', 'MDF Platte 19 mm', 'Panneau MDF', 'Sand lime brick 175', 'Kalksandstein', 'Granite slab', 'Granitplatte', 'Granite worktop'];
const REALISTIC = [
  ...REALISTIC_TYPES.flatMap((t) => ['Erdgeschoss', '1. Obergeschoss', 'Untergeschoss', 'Dachgeschoss', 'Attika', 'Rez-de-chaussée', 'RDC', 'Sous-sol',
    '1er étage', 'Ground Floor', 'Basement', 'Piano terra', 'Doors', 'Türen', 'Portes', 'Windows', 'Fenster', 'Fenêtres', 'Railings', 'Stairs',
    'Columns', 'Structural Framing', 'M_Rectangular Column', 'M_Single-Flush', 'Wandbekleidung', 'Einbaumöbel', 'Compound Ceiling', 'Structure',
    'Core', 'Substrate', 'Finish', 'Layer', 'Schicht', 'Tragschicht', 'Couche', 'Bekleidung', 'Verkleidung', 'Belag', 'T-01', 'AW 01', 'IW 175']
    .flatMap((w) => [`${w}:${t}`, `${t}:${w}`, `${w}:${t}:123456`])),
  ...REALISTIC_TYPES.flatMap((t) => ['T-01', 'F-02', 'IW 175', 'K01', 'PU 20', 'EP 20', 'PU-20', '15MPa', '15 MPa', '5kN/m²', '15N/mm²', '2 kN/m']
    .flatMap((w) => [`${t} ${w}`, `${w} ${t}`])),
  ...['lackiert', 'weiss lackiert', 'painted', 'primed', 'furniert', 'melaminbeschichtet', 'beschichtet', 'grundiert', 'feuchtebeständig', 'hydrofuge',
    'ignifuge', 'laqué', 'Paneel', 'Verkleidung', 'Holzwerkstoff', 'Sockelleiste', 'formaldehydfrei', 'ohne Formaldehyd']
    .flatMap((w) => [`MDF Platte ${w}`, `Panneau MDF ${w}`, `Sand lime brick ${w}`, `Granitplatte ${w}`]),
  // Astra and Opus on 03964789a0: steel grades, makers, a family prefix or treatment in its own part, more treatments and uses.
  'Stairs:St 37-2:Granitplatte 30 mm', 'MDF Platte 19 mm:Schicht St 37-2 2 mm', 'MDF Platte 10 St', 'Kalksandstein St 37', 'EGGER MDF™ Platte 19 mm',
    'Kronospan MDF Platte 19 mm', 'SWISS KRONO MDF Platte 19 mm', 'Xella Kalksandstein 175', 'Silka Kalksandstein', 'Calsitherm calcium silicate 50 mm', 'Xella calcium silicate', 'MDF Platte 19 St 37-2', 'Plaqué granit', 'MDF Platte 19 mm W1000 ST9', 'MDF Platte 19 mm H1145 ST19',
  'MDF Platte 19 mm:10 St. 2800 × 2070 mm', 'MDF Platte ST9', 'Schicht 2 St-37 2 mm:MDF Platte', 'MDF Platte 2 St 37.4',
  'MDF Platte 19 St 37, lackiert', 'MDF Platte U100 ST37', 'MDF Platte 19 St 37 m2', 'MDF Platte 2 St 37 x 50', 'MDF Platte 10 St, lackiert', 'MDF Platte 10 St lackiert', 'MDF Platte 10 St. lackiert', 'MDF Platte 19 St S 235',
  'MDF Platte 19 St W 23', 'MDF Platte 19 St S235', 'MDF Platte 2 St x 50', 'MDF Platte 19 St E 355',
  'Natursteinplatte Quarzit', 'Naturstein druckfest', 'Granitplatte Quarzit', 'Quarz Arbeitsplatte Granit', 'Granitplatte bedruckt',
  'Dalle granit plaquée', 'Panneau MDF plaqué', 'Doors:M_Single-Flush:MDF board 19 mm',
    'EG:Türen:T-01 MDF 40 mm:lackiert', 'Granite slab:lackiert', 'MDF Platte:Eiche', 'Panneau MDF sans formol', 'Granite slab MR', 'Sand lime brick MR',
  ...['laccato', 'verniciato', 'impiallacciato', 'peint', 'plaqué', 'mélaminé', 'skirting', 'Wandverkleidung', 'Wandbekleidung', 'Türblatt', 'Fronten', 'MR',
    'E1', 'CARB2', 'durchgefärbt', 'Eiche furniert'].flatMap((w) => [`MDF ${w}`, `Pannello MDF ${w} 19 mm`, `MDF Platte 19 mm:${w}`, `Granitplatte ${w}`]),
  'Lastra in MDF 19 mm', 'Pannello MDF 19 mm', 'Lastra in granito', 'MDF™ Platte 19 mm', 'MDF® Platte 19 mm', 'MDF© Platte', 'Kalksandstein™ 175',
];
/** Names with no decisive key and a letter outside the closed set: as on main. */
const OUT_OF_SCOPE = ['Kalksandstein Wienerberger Łódź', 'Brettschichtholz Fichte č', 'Beton ΔT 20', 'Stahl α', 'EPS ε', 'Beton C25/30 Š', 'Holz Ł', 'Stahlbeton Ω', 'Bew\ufff9ehrung', 'МDF Holz PVC'];

export const SWEEP_NAMES = [...new Set([...astraNames(), ...STEMS.flatMap((s) => MODIFIERS.flatMap((m) => [`${s} ${m}`, `${m} ${s}`])), ...WRAPPED, ...REALISTIC, ...OUT_OF_SCOPE])];

/** What `match` (this branch's `matchMaterials`, or a ref's in the baseline script) assigns each name. */
export async function assignedAll(match: typeof matchMaterials, dataset: LcaDataset, names: readonly string[]): Promise<Map<string, string | null>> {
  const { assignments } = await match(names.map((materialName, elementId) => ({ elementId, materialName, quantities: { kg: 1 } })), dataset);
  // Assignments are keyed by the trimmed name (`materialKey`), and trim drops a leading BOM too.
  return new Map(names.map((n) => [n, assignments.get(n.trim())?.code ?? null]));
}

const SAND_LIME = /\b(?:sand[ -]?lime|calcium silicate|silico-calcaire)\b/i;
const UNIT_FORM = /\b(?:brick|block|stone|stein|kalksandstein|masonry|mauerwerk|maçonnerie|brique|bloc)(?:s|e|work)?(?!\p{L})/iu;
const STONE = /(?<!\p{L})(?:granit|natural stone|pierre naturelle|naturstein)/iu;
const SLAB_FORM = /(?<!\p{L})(?:slabs?|tiles?|paving|pavers|cladding|floor(?:ing)?|platten?|dalles?|plaques?|carrelage|revêtement|pavés?|(?:boden)?belag)(?!\p{L})|(?:stein|granit)(?:platten?|fliesen?)(?!\p{L})/iu;
const WORKTOP_FORM = /(?:(?<!\p{L})(?:worktops?|countertops?|plans?[\s-]+de[\s-]+travail)|(?:(?<!\p{L})|stein|granit)arbeitsplatten?)(?!\p{L})/iu;
// IMITATION and BINDER are written apart from synonyms.ts, so the oracle does not move when a matcher list does.
// Quartzite is a stone and `druckfest` a property, not a quartz or print look.
const IMITATION = /dekor|decor|look|effe[ck]t|effet|aspect|fa[cç]on|optik|imitat|simulat|nachbild|faux|laminat|schichtstoff|(?<!\p{L})hpl|r[eé]sin|vinyl|c[eé]ram|keramik|steinzeug|porcelain|porzellan|stoneware|kunstharz|kunststein|melamin|komposit|composite|quart?z(?!it)|engineered|mineralwerkstoff|acryl|solid[^\p{L}]+surface|sinter|agglom[eé]r|corian|dekton|silestone|druck(?!fest)|print|folie|foliert/iu;
const MDF = /\bmdf\b/i;
const BINDER = /(?:mortars?|renders?|adhesives?|adh[eé]sifs?|plasters?|glue|grout|seal(?:er|ant)|caulk(?:ing)?|m(?:ö|oe)rtel(?:bett)?|putze?|kleber|leim|mortiers?|enduits?|colles?|crépi|grouting|joint(?:ing)?|coating|primer|waterproofing|impregnation|impregnator|repellent|hydrofugeant|imperméabilisant|primaire|[eé]tanch[eé]it[eé]|\p{L}*silikon\p{L}*|(?<!\p{L})fugen?|\p{L}*spachtel(?:masse|ung)?|\p{L}*(?:fugenmasse|fugenf(?:ü|ue)ller|fugendicht|dichtmittel|grundier(?:ung|mittel|farbe)|beschichtung|abdichtung|anstrich|impr(?:ä|ae)gn(?:ierung|iermittel|at|ier(?:ö|oe)l|lasur|grund|farbe))|\p{L}*(?:fugensand|fugenband|kitt|lasur|abdichtband)\p{L}*)(?!\p{L})/iu;
const NEGATION = /\b(?:ohne|without|sans)\b/i;
const KNOWN = [
  'fa[cç]ade', 'fassade', 'roof', 'dach', 'toiture', 'decke', 'ceiling', 'walls?', 'wand', 'mauer', 'murs?', 'floor', 'boden', 'sol', 'plancher',
  'honed', 'geschliffen', 'adouci', 'brushed', 'gebürstet', 'brossé',
  'natur', 'natural', 'naturel(?:le)?', 'matte?',
  'satin', 'smooth', 'glatt', 'collée?s?', 'posée?s?', 'verlegt', 'geklebt', 'gemauert', 'vermörtelt', 'verfugt',
  'laid', 'glued', 'bedded',
  'white', 'wei(?:ss|ß)', 'blanc(?:he)?', 'gr[ae]y', 'grau', 'grise?', 'black', 'schwarz', 'noire?', 'red', 'rot', 'rouge', 'beige', 'brown', 'braun',
  'brun', 'green', 'grün', 'verte?', 'blue', 'blau', 'bleu', 'yellow', 'gelb', 'jaune', 'light', 'hell', 'claire?', 'dark', 'dunkel', 'foncée?',
  'anthra(?:cite|zit)', 'cr[eè]me?', 'cream', 'thick', 'dick', 'épais(?:se)?', 'thin', 'dünn', 'mince', 'large', 'gro(?:ss|ß)', 'grande?', 'small', 'klein',
  'petite?', 'fine?', 'fein', 'coarse', 'grob', 'massive', 'massiv', 'massif', 'solid', 'voll', 'hollow', 'hohl', 'load', 'bearing', 'tragende?',
  'porteu(?:r|se)', 'interior', 'exterior', 'internal', 'external', 'innen', 'au(?:ss|ß)en', 'intérieure?', 'extérieure?', 'standard', 'format',
  'normal', 'wide', 'breit', 'narrow', 'schmal', 'long', 'lang', 'short', 'kurz', 'high', 'hoch', 'low', 'heavy', 'schwer', 'leicht', 'lightweight',
  'for', 'the', 'and', 'with', 'und', 'mit', 'für', 'aus', 'auf', 'pour', 'des', 'avec', 'les', 'aux',
  'neu', 'new', 'bestehend', 'bestand', 'existing', 'existant', 'abbruch', 'demolition', 'typ', 'type', 'variante', 'generic', 'default',
  'dicke', 'stärke', 'épaisseur', 'thickness', 'breite', 'höhe', 'länge', 'gro(?:ss|ß)format', 'stk', 'stück', '(?:innen|au(?:ss|ß)en|trenn)wand',
  'antik', 'satiniert', 'feingeschliffen', 'kalibriert', 'gefast', 'chamfered', 'rutschfest', 'antidérapante?', 'anti', 'slip', 'rectifiée?',
  'cloison', 'bad', 'sockel', '[mkg]pa', '(?:hell|dunkel|mittel)grau', 'nero', 'bianco', 'grigio', 'elfenbein', 'sandfarben',
];
/**
 * The words a decisive pick may stand beside, typed out here rather than read
 * from the matcher, per target: its own names and forms, then {@link KNOWN}
 * finishes, laying, colours, sizes and connectives. Numbers say nothing, and
 * neither do the two-letter units, formats and connectives.
 */
/** KBOB's cut (11.016) and polished (11.017) slabs, named by their finish. */
const VARIANT: Record<string, RegExp> = {
  '11.016': /(?<!\p{L})(?:cut|sawn|gesägt|scié|geschnitten|coupée?)(?!\p{L})/iu,
  '11.017': /(?<!\p{L})(?:polished|poliert|polie?|gloss|glossy|hochglanz)(?!\p{L})/iu,
};
/** Rough or textured stone finishes: no honed slab (11.015) or worktop, but a plain qualifier beside sand-lime or MDF (Opus on a28d8566f1). */
const STONE_FINISH = ['rau', 'sandblasted', 'gestrahlt', 'textured', 'strukturiert', 'flamed', 'geflammt', 'flammé', 'split', 'gespalten', 'rough', 'raw', 'roh', 'brut', 'gestockt', 'bouchardée?', 'bush', 'hammered',
  'leathered', 'tumbled'];
const STONE_FINISHED = new RegExp(`(?<!\\p{L})(?:${STONE_FINISH.join('|')})(?!\\p{L})`, 'iu');
const KNOWN_FOR: Record<string, readonly string[]> = {
  '02.002': ['sand', 'lime', 'sandlime', 'calcium', 'silicate', 'silico', 'calcaire', 'kalksand\\p{L}*', 'bricks?', 'brickwork', 'blocks?', 'blockwork',
    'masonry(?:work)?', 'stones?', 'units?', 'mauerwerk', 'steine?', 'planstein', 'blocs?', 'briques?', 'maçonnerie', 'silka', ...STONE_FINISH],
  '11.015': ['(?:granit|naturstein)\\p{L}*', 'granite', 'stones?', 'pierre', 'slabs?', 'tiles?', 'paving', 'pavers?', 'cladding', 'floor(?:ing)?',
    'platten?', 'fliesen?', '(?:boden)?belag', 'dalles?', 'plaques?', 'carrelage', 'revêtement', 'pavés?', 'steine?'],
  '21.007': ['(?:granit|naturstein)\\p{L}*', 'granite', 'stones?', 'pierre', 'worktops?', 'countertops?', 'arbeitsplatten?',
    'kitchen', 'küche', 'cuisine'],
  '11.016': ['(?:granit|naturstein)\\p{L}*', 'granite', 'stones?', 'pierre', 'slabs?', 'tiles?', 'platten?', 'fliesen?', 'dalles?', 'plaques?',
    'cut', 'sawn', 'gesägt', 'scié', 'geschnitten', 'coupée?'],
  '11.017': ['(?:granit|naturstein)\\p{L}*', 'granite', 'stones?', 'pierre', 'slabs?', 'tiles?', 'platten?', 'fliesen?', 'dalles?', 'plaques?',
    'polished', 'poliert', 'polie?', 'gloss', 'glossy', 'hochglanz'],
  '07.012': ['mdf', 'wood', 'timber', 'holz', 'bois', 'medium', 'density', 'densité', 'moyenne', 'mitteldichte', 'fib(?:re|er)s?', 'faser(?:platte)?',
    'fib(?:re|er)board', 'boards?', 'panels?', 'panneaux?', 'sheets?', 'plates?', 'platten?', 'mdf(?:platte|board)', 'cladding', 'lastr[ae]', 'pannell[oi]', 'lackiert', 'painted', 'primed', 'furniert', 'veneered', '(?:melamin)?beschichtet',
    'grundiert', 'feuchtebeständig', 'hydrofuge', 'ignifuge', 'laquée?', 'paneel', 'verkleidung', 'holzwerkstoff', 'sockelleiste', 'laccato', 'verniciato',
    'impiallacciato', 'peinte?', 'plaques?', 'plaquée?', 'mélaminée?', 'skirting', 'wand(?:ver|be)kleidung', 'türblatt', 'fronten', 'carb2?', 'durchgefärbt', 'mr', 'egger', 'kronospan', 'swiss', 'krono', 'pfleiderer', 'finsa', 'sonae', 'arauco', 'fibraplac', 'valchromat', 'medite',
    ...STONE_FINISH],
};
const SHORT = /^(?:mm|cm|dm|[µμ]m|kg|kn|mk|ae|ca|nr|de|en|la|le|et|du|au|un|il|lo|di|da|of|in|on|or|ou|im|am|an|zu|to)$/i;
/** A binder and the `free` after it: the units come without it. */
const WITHOUT_BINDER = /(?<!\p{L})(?:mortars?|m(?:ö|oe)rtel|adhesives?|glue|plaster|render)[\s-]*(?:free|frei|less|los)(?!\p{L})/giu;
/** Sand-lime formats, known beside Kalksandstein only. */
const FORMAT = /^(?:nf|df|ks|xl)$/i;
/**
 * A letter standing alone may spell a code (`P. U.`, `p.v.c.`). Known only as `z.B.`, `u.a.`, `d.h.`, `i.a.` or `o.ä.`, French `à` or
 * an elision (`d'outre-mer`), `x` between numbers, after `Typ` or before `=`.
 */
const LONE_LETTER = /(?<!\p{L})(?<!(?:typ|type|variante|klasse|class)\P{L}*)(?![aà](?!\p{L}))\p{L}(?!\p{L}|\p{N}|\s*=)/iu;
const DIMENSION_X = /(?<=\d|mm|cm|m)\s*x(?=\s*\d)/giu;
/** A unit after a number (`2 m`), a letter after `KS` (`KS-L`) or a type, a fire class (`B-s1, d0`), German `u.`. */
const UNIT_LETTER = /(\d)\s*[mltgwnhsv](?!\p{L})(?![^\p{L}\p{N}]+[a-wyz](?![\p{L}\p{N}])(?!\s*=|\P{L}*s\d))/giu;
/** A unit per length or mass after a number (`2 kN/m`, `2kg/m`). */
const PER_UNIT = /(\d)\s*\p{L}{1,2}\s*\/\s*[mltgwnhsv](?!\p{L})/giu;
const CONDUCTIVITY = /(?<!\p{L})w\s*\/\s*\(?\s*m\s*[·.*]?\s*k(?!\p{L})\s*\)?/giu;
/** French `ép.`, or `ep` before a length; a bare `EP` is a code. */
const THICKNESS = /(?<!\p{L})(?:ép(?!\p{L})\.?|ep\.?(?=\s*[\d.,]+\s*(?:mm|cm|dm|m)(?![\p{L}\d])))/giu;
/** A French elision (`l'extérieur`, `d'outre-mer`). */
const ELISION = /(?<!\p{L})[cdjlmnst]['’]\s*(?=\p{L}{2})/giu;
const TYPE_LETTER = /((?:typ|type|variante|klasse|class|ks)\P{L}*)\p{L}(?!\p{L})/giu;
const FIRE_CLASS = /(?<!\p{L})\p{L}\P{L}*s\d|(?<!\p{L})[uaà](?!\p{L})/giu;
/** Two lone letters with only marks between: always a spelled code (`Typ P U`, `p=u`, `60 P.U.`). */
const LETTER_PAIR = /(?<![\p{L}\p{N}])\p{L}[^\p{L}\p{N}]+\p{L}(?![\p{L}\p{N}])/u;
const ABBREVIATION = /(?<!\p{L})(?:(?:z\.\s*b|u\.\s*a|d\.\s*h|i\.\s*a)\.|o\.\s*ä(?:\.|$))/giu;
/** A `:` wrapper part: an id, a level, or Revit categories, trades and known words only, typed here apart from the matcher. */
const ID_LEVEL = /^[^\p{L}]*$|^\P{L}*(?:\d+\P{L}*(?:er|e|st|nd|rd|th)?\P{L}*)?(?:eg|og|ug|dg|kg|level|étage|etage|(?:erd|ober|unter|dach)?geschoss|attika|niveau|storey|stockwerk|ebene|rdc|rez\P{L}+de\P{L}+chaussée|sous\P{L}+sol|ground\P{L}+floor|basement|piano\P{L}+terra)(?:\P{L}*(?:\d{1,3}\p{L}?|\p{L}))?\P{L}*$/iu;
const CATEGORY = /^(?:basic|casework|furniture|systems|curtain|panels?|compound|models?|specialty|equipment|millwork|möbel|innenausbau|ausbau|schreiner(?:arbeiten)?|wände|mobilier|meubles?|menuiserie|agencement|floors|roofs|ceilings|doors|türen|portes|windows|fenster|fenêtres|railings|stairs|columns?|structural|framing|rectangular|single|flush|(?:wand)?bekleidung|einbaumöbel|structure|core|substrate|finish|layer|(?:trag)?schicht|couche|verkleidung|belag)$/iu;
/** The words known beside `now`: its own, then {@link KNOWN}; one regex per code. */
const KNOWN_RE = new Map<string, RegExp>();
const knownFor = (now: string) => KNOWN_RE.get(now) ?? KNOWN_RE.set(now, new RegExp(`^(?:${[...(KNOWN_FOR[now] ?? []), ...KNOWN].join('|')})$`, 'iu')).get(now)!;
/** A type mark (`T-01`) or wall type (`IW 175`), not a code before a number (`PU 20`, `GK 12.5`), typed here apart from the matcher. */
const TYPE_MARK = /(?<![\p{L}\d.])(?:\p{Lu}-\d+|(?:IW|AW|TW)[- ]?\d+)(?![\p{L}\d])/gu;
/** EGGER textures after a décor code (`W1000 ST9`), a closed list typed here apart from the matcher; no steel grade. */
const DECOR_TEXTURE = /(\b[WHUF]\d{3,4}\s*)ST(?:2|9|10|12|15|16|19|20|22|28|38)(?!\d)/gu;
/** `St` after a number is Stück only at the end of a part, before a word or before a length (`10 St 12 mm`, `10 St. 2800 × 2070 mm`). */
const STUECK = /(\d\s*)st\.?(?![\p{L}\d])(?=\s*(?:$|,|\p{L}{3}|\d[\d.,]*\s*(?:mm|cm|m)(?![\p{L}\d])|\d+\s*[x×]\s*\d+\s*(?:mm|cm|m)(?![\p{L}\d])))/giu;
const OAK_VENEER = /(?<!\p{L})(?:eiche\s+furniert|furniert\s+eiche)(?!\p{L})/giu;
const wrapper = (part: string, known: RegExp) => ID_LEVEL.test(part.trim()) || part.split(/[^\p{L}]+/u).filter((w) => w.length > 1).every((w) => (w.length === 2 ? SHORT.test(w) || known.test(w) : known.test(w) || CATEGORY.test(w)));
const KEYED = /sand[ -]?lime|calcium silicate|silico-calcaire|kalksand|granit|natural stone|pierre naturelle|naturstein|(?<!\p{L})mdf/iu;
/** Whether every word of `affirmed` is known beside `now`. */
const allKnown = (text: string, now: string, known: RegExp) => {
  const affirmed = text.replace(THICKNESS, ' ').replace(CONDUCTIVITY, ' ');
  const plainLetters = affirmed.replace(ABBREVIATION, ' ').replace(ELISION, ' ').replace(DIMENSION_X, ' ').replace(PER_UNIT, '$1').replace(UNIT_LETTER, '$1');
  if (LETTER_PAIR.test(plainLetters)) return false;
  if (LONE_LETTER.test(plainLetters.replace(TYPE_LETTER, '$1').replace(FIRE_CLASS, ' ').replace(/[µμ]/gu, 'u').replace(/λ/gu, ' '))) return false;
  return affirmed.split(/[^\p{L}]+/u).filter(Boolean).every((w) => (w.length === 2 ? SHORT.test(w) || (now === '02.002' && FORMAT.test(w)) || known.test(w) : w.length < 2 || known.test(w)));
};
/** A negation keyword and the word after it, as the matcher reads a look or a binder. */
const NEGATED_WORD = /(?<!\p{L})(?:ohne|without|sans|senza|kein\p{L}*)\s+\p{L}+/giu;

/**
 * Whether a name may assign `now` where main assigned `main`: Kalksandstein
 * for a sand-lime unit, a natural stone slab for a granite or natural stone
 * slab or tile, the worktop for a worktop, and MDF for an MDF name. Those
 * names may also drop to unassigned, and so may a masonry unit beside a
 * binder. A stone-look name or one with a binder (each unless negated, and
 * KBOB's own `colle UF` aside) may only drop to unassigned, and so may a
 * name with any word outside {@link KNOWN_FOR} its target. Nothing else moves.
 */
export function allowedChange(authored: string, main: string | null, now: string | null): boolean {
  const dashed = authored.replace(/[™℠©]/gu, ' ').normalize('NFKC').replace(/\p{Dash}/gu, '-');
  const name = dashed.replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, '').replace(/[\u02b9\u02bc]/gu, "'");
  if (main?.startsWith('02.') && BINDER.test(name) && !NEGATION.test(name) && now === null) return true;
  const sandLime = SAND_LIME.test(name), stone = STONE.test(name), mdf = MDF.test(name);
  if (now === null) return sandLime || stone || mdf;
  // A character outside the closed set, or `plan de travail` split by marks, decides nothing.
  if (OUTSIDE.test(dashed)) return false;
  // KBOB's MDF is UF-bonded: a formaldehyde-free board, negated or not, is another product.
  if (/formald[eé]h?[iy]d|(?<!\p{L})formol(?!\p{L})/iu.test(name)) return false;
  if (/(?<!\p{L})plans?\P{L}*[^\p{L}\s-]\P{L}*de(?!\p{L})|(?<!\p{L})de\P{L}*[^\p{L}\s-]\P{L}*travail(?!\p{L})/iu.test(name)) return false;
  // KBOB's own MDF names `colle UF` after MDF; before it, or beside any other code, it is a binder (`Colle UF pour MDF`).
  const affirmed = name.replace(/plans?[\s-]+de[\s-]+travail/giu, ' worktop ').replace(NEGATED_WORD, ' ').replace(WITHOUT_BINDER, ' ').replace(now === '07.012' ? /(?<=(?:mdf|densit[eé]\P{L}+moyenne)\P{L}.*)colle[^\p{L}]+uf/giu : /$^/, ' ');
  if (BINDER.test(affirmed)) return false;
  // A `:` part without the key must be a wrapper (`Casework:MDF board:123456`): an id, a level, categories and known words only.
  // `St` is Stück only after a number; oak veneer is a veneer.
  const parts = affirmed.replace(TYPE_MARK, ' ').replace(DECOR_TEXTURE, '$1').replace(STUECK, '$1').replace(OAK_VENEER, 'furniert').split(':'), keyed = parts.filter((p) => KEYED.test(p));
  const known = knownFor(now);
  if (parts.some((p) => !KEYED.test(p) && !wrapper(p, known))) return false;
  // A decisive pick stands only beside known words, whatever an unknown one is.
  if (!allKnown(keyed.length > 0 ? keyed.join(' ; ') : affirmed, now, known)) return false;
  if (now === '02.002') return sandLime && UNIT_FORM.test(name);
  if (stone && IMITATION.test(affirmed)) return false;
  if (stone && now !== '07.012' && STONE_FINISHED.test(affirmed)) return false;
  if (now === '11.015') return stone && SLAB_FORM.test(name);
  if (now === '11.016' || now === '11.017') return stone && SLAB_FORM.test(name) && VARIANT[now].test(affirmed);
  // A floor, roof or ceiling beside a worktop names a second form, outside a level part (`Ground Floor:Granite worktop`).
  if (now === '21.007') return stone && WORKTOP_FORM.test(name) && !/(?<!\p{L})(?:floor|boden|sol|plancher|roof|dach|toiture|ceiling|decke|plafond)(?!\p{L})/iu.test(parts.filter((p) => !ID_LEVEL.test(p.trim())).join(':'));
  return now === '07.012' && mdf;
}
