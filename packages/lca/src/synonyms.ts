/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Terms spelling out an excluded abbreviation (KBOB `Polystyrol extrudiert, JACKODUR EVO`); `ohne EPS` keeps `Perlite expansée`. */
export const SPELLED_OUT: Readonly<Record<string, readonly string[]>> = { xps: ['polystyrol extrudiert', 'polystyrene extrude'], eps: ['polystyrol expandiert', 'polystyrene expanse'] };
/** Abbreviations product names glue into compounds (`XPSDämmplatte`), too short for plain containment. */
export const ABBREVIATIONS: ReadonlySet<string> = new Set(Object.keys(SPELLED_OUT));

/** Authored terms (folded) to German KBOB vocabulary. Longer keys are more specific. */
export const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Dutch
  staal: ['Stahl', 'Stahlprofil'],
  prefab: ['Fertigteil', 'Betonfertigteil'],
  prefabbeton: ['Betonfertigteil'],
  isolatie: ['Daemmung', 'Waermedaemmung'],
  gevel: ['Fassade'],
  ihwg: ['Hochbaubeton'],
  hout: ['Holz'],
  // English
  concrete: ['Beton', 'Hochbaubeton'],
  'cast in situ': ['Ortbeton', 'Hochbaubeton'],
  steel: ['Stahl', 'Stahlprofil'],
  rebar: ['Armierungsstahl'],
  insulation: ['Daemmung', 'Waermedaemmung'],
  'rigid insulation': ['Polystyrol extrudiert', 'XPS', 'EPS'],
  'semi-rigid insulation': ['Glaswolle', 'Steinwolle'],
  'thermal barriers': ['Waermedaemmung'],
  masonry: ['Mauerwerk'],
  brick: ['Backstein', 'Mauerwerk'],
  'concrete block': ['Zementstein', 'Betonstein'],
  plasterboard: ['Gipskartonplatte'],
  plywood: ['Sperrholzplatte'],
  'dimensional lumber': ['Konstruktionsholz', 'Brettschichtholz'],
  lumber: ['Konstruktionsholz'],
  timber: ['Holz', 'Konstruktionsholz'],
  wood: ['Holz'],
  'wood flooring': ['Parkett'],
  sheathing: ['Holzwerkstoff', 'Sperrholzplatte'],
  epdm: ['Dichtungsbahn', 'EPDM'],
  roofing: ['Dachdeckung', 'Dichtungsbahn'],
  'ceramic tile': ['Keramikplatte', 'Steinzeugplatte'],
  glass: ['Glas', 'Flachglas'],
  aluminum: ['Aluminium', 'Aluminiumblech'],
  grout: ['Moertel', 'Zementmoertel'],
  // French
  acier: ['Stahl'],
  bois: ['Holz'],
  verre: ['Glas'],
  // German generic to KBOB specific
  bewehrung: ['Armierungsstahl'],
  bewehrungsstahl: ['Armierungsstahl'],
  bewehrungsstaehle: ['Armierungsstahl'],
  bewehrungseisen: ['Armierungsstahl'],
  'waermedaemmung druckfest': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS'],
  'waermedaemmung weich': ['Glaswolle', 'Steinwolle', 'Weichfaserplatte'],
  'waermedaemmung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS', 'Schaumglas'],
  waermedaemmung: ['Glaswolle', 'Steinwolle', 'Polystyrol expandiert EPS'],
  'daemmung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS', 'Schaumglas'],
  'daemmung weich': ['Glaswolle', 'Steinwolle', 'Weichfaserplatte'],
  'isolierung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS'],
  ortbeton: ['Hochbaubeton'],
  stahlbeton: ['Hochbaubeton'],
  leichtbeton: ['Porenbetonstein', 'Leichtzementstein'],
  trockenbau: ['Gipskartonplatte', 'Gipsfaserplatte'],
  rigips: ['Gipskartonplatte'],
  gipsplatte: ['Gipskartonplatte'],
  naturstein: ['Natursteinplatte'],
  edelstahl: ['Chromstahl', 'Chromnickelstahl'],
  zink: ['Zinkblech', 'Titanzinkblech'],
  aluminium: ['Aluminiumblech'],
  vorfabriziert: ['Betonfertigteil'],
  fertigbeton: ['Betonfertigteil'],
  kies: ['Rundkies', 'Kies'],
  bitumen: ['Dichtungsbahn bituminös'],
  bitumenbahn: ['Dichtungsbahn bituminös'],
  dachdeckung: ['Dichtungsbahn'],
};

/**
 * Words a key affirms beyond its terms. Reinforced concrete has rebar, which
 * KBOB books as its own entry: `Hochbaubeton (ohne Bewehrung)` is listed for
 * it but never assigned.
 */
export const IMPLIES: Readonly<Record<string, readonly string[]>> = { stahlbeton: ['armierungsstahl'] };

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
