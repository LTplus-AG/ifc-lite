/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What people call building parts, for the element search: "Treppe" finds an
 * `IfcStair` whose own name says nothing of the kind. All five interface
 * languages at once, because a model often speaks another language than the
 * interface. Search input only, never shown.
 */

/** Singular and plural; classes without their "Ifc". */
const WORDS: readonly (readonly [classes: string, words: string])[] = [
  ['wall wallstandardcase wallelementedcase', 'wall walls Wand Wände mur murs muro muri parete pareti стена стены'],
  ['door doorstandardcase', 'door doors Tür Türen porte portes porta дверь двери'],
  ['window windowstandardcase', 'window windows Fenster fenêtre fenêtres finestra finestre окно окна'],
  ['slab slabstandardcase slabelementedcase', 'slab slabs floor floors ceiling ceilings Decke Decken Bodenplatte dalle dalles plancher soletta solette solaio solai плита плиты перекрытие перекрытия'],
  ['column columnstandardcase', 'column columns pillar Stütze Stützen Säule Säulen poteau poteaux colonne colonnes pilastro pilastri colonna колонна колонны'],
  ['beam beamstandardcase', 'beam beams Träger Balken Unterzug Unterzüge poutre poutres trave travi балка балки'],
  ['member memberstandardcase', 'member members rafter rafters Stab Stäbe Sparren chevron chevrons asta aste стержень стержни'],
  ['plate platestandardcase', 'plate plates Platte Platten plaque plaques piastra piastre пластина пластины'],
  ['stair stairflight', 'stair stairs staircase Treppe Treppen escalier escaliers scala scale лестница лестницы'],
  ['ramp rampflight', 'ramp ramps Rampe Rampen rampes rampa пандус пандусы'],
  ['roof', 'roof roofs Dach Dächer toit toits toiture tetto tetti крыша крыши кровля'],
  ['covering', 'covering coverings finish ceiling ceilings Belag Beläge Bekleidung revêtement revêtements plafond rivestimento rivestimenti soffitto покрытие покрытия потолок'],
  ['curtainwall', 'facade façade Fassade Fassaden facciata facciate фасад фасады'],
  ['railing', 'railing railings handrail Geländer garde-corps ringhiera ringhiere parapetto перила ограждение'],
  ['footing', 'footing footings foundation foundations Fundament Fundamente fondation fondations semelle fondazione fondazioni фундамент фундаменты'],
  ['pile', 'pile piles Pfahl Pfähle pieu pieux palo pali свая сваи'],
  ['furniture furnishingelement systemfurnitureelement', 'furniture Möbel meuble meubles mobilier mobile mobili arredo мебель'],
  ['space', 'space spaces room rooms Raum Räume Zimmer pièce pièces espace local stanza stanze locale locali vano помещение помещения комната комнаты'],
  ['buildingstorey', 'storey storeys story stories level levels Geschoss Geschosse Stockwerk étage étages niveau niveaux piano piani этаж этажи'],
  ['openingelement', 'opening openings Öffnung Öffnungen ouverture ouvertures apertura aperture проём проёмы'],
  ['pipesegment pipefitting', 'pipe pipes Rohr Rohre tuyau tuyaux tubo tubi труба трубы'],
  ['ductsegment ductfitting', 'duct ducts Kanal Kanäle gaine gaines condotto condotti воздуховод воздуховоды'],
  ['lightfixture', 'lamp lamps light lights Leuchte Leuchten Lampe Lampen luminaire luminaires lampada lampade светильник светильники'],
  ['sanitaryterminal', 'sink sinks toilet toilets Waschbecken Toilette Toiletten lavabo lavabi sanitaire sanitaires sanitario sanitari раковина унитаз'],
];

/** Lower case without accents, so "fenetre" finds what "fenêtre" does. */
const fold = (text: string) => text.toLowerCase().replaceAll('ß', 'ss').normalize('NFD').replace(/\p{M}/gu, '');
/** The other common way to type an umlaut: "Tuer". */
const spelledOut = (text: string) => fold(text.toLowerCase().replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue'));

const CLASSES: readonly { types: string[]; words: Set<string> }[] = WORDS.map(([classes, words]) => ({
  types: classes.split(' ').map((name) => `ifc${name}`),
  words: new Set(words.split(' ').flatMap((word) => [fold(word), spelledOut(word)])),
}));

/** Shorter than this, the start of a word names too many things. */
const MIN_PREFIX = 3;

/** The lower-case IFC classes an everyday word stands for: `true` for the whole word, `false` for its start. */
export function classesForWord(typed: string): ReadonlyMap<string, boolean> {
  const needle = fold(typed.trim());
  const found = new Map<string, boolean>();
  if (!needle) return found;
  for (const { types, words } of CLASSES) {
    const whole = words.has(needle);
    if (!whole && (needle.length < MIN_PREFIX || ![...words].some((word) => word.startsWith(needle)))) continue;
    for (const type of types) if (whole || !found.has(type)) found.set(type, whole);
  }
  return found;
}
