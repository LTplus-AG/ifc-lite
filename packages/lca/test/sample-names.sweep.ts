/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stem x modifier names around #13669 and #13691, in en/de/fr and both orders.
 * fixtures/sample-names-main.json holds what main's `matchMaterials` assigns
 * each name on fixtures/synthetic-matcher.json (`null`: unassigned), and
 * INTENDED what this branch changes on purpose. A later change that moves a
 * name rebuilds the baseline with scripts/sample-names-baseline.mjs and
 * replaces INTENDED with its own changes.
 */

import type { LcaDataset, matchMaterials } from '../src/index.js';

const STEMS = ['Granite', 'Natural stone', 'Sand lime', 'Sandlime', 'Calcium silicate', 'Granit', 'Naturstein', 'Kalksandstein', 'Pierre naturelle', 'Silico-calcaire', 'MDF', 'Wood', 'Holz', 'Bois'];
const MODIFIERS = [
  'plate', 'block', 'blocks', 'profile', 'façade', 'facade', 'roof', 'element', 'fibre', 'ballast', 'composite', 'White', 'wall', 'units', 'dust', 'terrazzo', 'panel', 'board', 'sheet', 'beam', 'column', 'foundation', 'kerb', 'step', 'stairs', 'window sill', 'coping', 'veneer', 'finish', 'polished', 'honed', 'grey', '30mm', '20 mm', 'bed', 'fill', 'gravel', 'aggregate', 'sand', 'powder', 'chips', 'concrete', 'cement', 'mortar', 'render', 'plaster', 'plasterboard', 'insulation', 'steel', 'glass', 'wood', 'slab', 'slabs', 'tile', 'tiles', 'paving', 'pavers', 'pavers jointing sand', 'pavers bedding sand', 'pavers bedding mortar', 'pavers sealer', 'tile adhesive', 'paving sand', 'cladding', 'floor', 'flooring', 'floorboards', 'brick', 'bricks', 'brickwork', 'masonry', 'stone', 'stones', 'blockwork', 'blockboard', 'sealer', 'grout', 'adhesive', 'worktop', 'countertop', 'stoneware tiles', 'plate 15mm', 'sand steel', 'frame', 'door', 'window', 'parquet', 'fibre board', 'brick mortar', 'blocks mortar', 'blocks mortar bed', 'brick render', 'blocks adhesive', 'brick plaster', 'brick Mörtel', 'brick mortier', 'stone mortar', 'brick wall', 'masonry mortar', 'masonry wall', 'masonry Platte', 'masonry mur', 'masonry revêtement', 'masonry panneau', 'masonry façade', 'masonrywork', 'MDF board', 'MDFplatte', 'MDF ohne Holz', 'Holzfenster',
  'Platte', 'Fassade', 'Kalk', 'Stein', 'Mauerwerk', 'Mauerstein', 'Stahl', 'Beton', 'Holz', 'Glas', 'Sand', 'Kies', 'Mörtel', 'Putz', 'Fliesen', 'Bodenbelag', 'Pflaster', 'Dach', 'Wand', 'Arbeitsplatte', 'Gipskarton', 'Dämmung', 'Splitt', 'Schotter', 'Fenster', 'Tür', 'Rahmen', 'Spanplatte', 'Faserplatte', 'ohne Mörtel',
  'revêtement', 'dalle', 'dalles', 'carrelage', 'pavé', 'mur', 'toiture', 'façade ventilée', 'mortier', 'enduit', 'sable', 'gravier', 'acier', 'verre', 'bois', 'béton', 'brique', 'maçonnerie', 'plan de travail', 'panneau', 'plaque', 'composite bois', 'composite de bois', 'fenêtre', 'porte', 'cadre',
];

export const SWEEP_NAMES = [...new Set(STEMS.flatMap((s) => MODIFIERS.flatMap((m) => [`${s} ${m}`, `${m} ${s}`])))];

/** What `match` (this branch's `matchMaterials`, or a ref's in the baseline script) assigns each name. */
export async function assignedAll(match: typeof matchMaterials, dataset: LcaDataset, names: readonly string[]): Promise<Map<string, string | null>> {
  const { assignments } = await match(names.map((materialName, elementId) => ({ elementId, materialName, quantities: { kg: 1 } })), dataset);
  return new Map(names.map((n) => [n, assignments.get(n)?.code ?? null]));
}

/**
 * Names whose match the fix changes on purpose, and the code they get now
 * (`null`: unassigned). Masonry followed by its mortar, render, adhesive or
 * plaster stays unassigned, as main mostly left it.
 */
export const INTENDED: Readonly<Record<string, string | null>> = {
  ...Object.fromEntries(
    ['Sand lime', 'Sandlime', 'Calcium silicate'].flatMap((s) =>
      ['block', 'blocks', 'brick', 'bricks', 'brickwork', 'blockwork', 'brick wall'].map((m) => [`${s} ${m}`, '02.002']),
    ),
  ),
  ...Object.fromEntries(
    ['Sand lime', 'Sandlime', 'Calcium silicate'].flatMap((s) => ['brick mortar', 'brick render', 'brick plaster', 'brick Mörtel', 'brick mortier', 'masonry mortar'].map((m) => [`${s} ${m}`, null])),
  ),
  // Main left `Sandlime blocks …` unassigned already.
  ...Object.fromEntries(['Sand lime', 'Calcium silicate'].flatMap((s) => ['blocks mortar', 'blocks mortar bed', 'blocks adhesive'].map((m) => [`${s} ${m}`, null]))),
  'Sand lime stone mortar': null,
  'Sand lime stone': '02.002',
  'Sand lime stones': '02.002',
  'stone Sand lime': '02.002',
  ...Object.fromEntries(
    ['Granite', 'Natural stone'].flatMap((s) =>
      ['masonry', 'masonry mortar', 'masonry wall', 'masonry Platte', 'masonry mur', 'masonry revêtement', 'masonry panneau', 'masonry façade'].map((m) => [`${s} ${m}`, null]),
    ),
  ),
  ...Object.fromEntries(['wood', 'Holz', 'bois'].flatMap((w) => [[`MDF ${w}`, '07.012'], [`${w} MDF`, '07.012']])),
  ...Object.fromEntries(['Wood', 'Holz', 'Bois'].map((w) => [`${w} MDF board`, '07.012'])),
  'composite bois MDF': '07.012',
  'composite de bois MDF': '07.012',
};
