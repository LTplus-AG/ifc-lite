/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { nearCountry } from './country-outline.js';

const INSIDE = {
  NL: { Amsterdam: [4.90, 52.37], Maastricht: [5.69, 50.85], Vaals: [6.02, 50.77], Venlo: [6.17, 51.37],
    Winschoten: [7.03, 53.14], Terschelling: [5.22, 53.36], Cadzand: [3.41, 51.37] },
  FR: { Paris: [2.35, 48.85], Strasbourg: [7.75, 48.58], Lauterbourg: [8.18, 48.97], Menton: [7.50, 43.775], Perpignan: [2.90, 42.70],
    Hendaye: [-1.77, 43.36], Dunkirk: [2.38, 51.03], Ouessant: [-5.10, 48.46], Givet: [4.82, 50.14], Chamonix: [6.87, 45.92] },
} as const;
const OUTSIDE = {
  NL: { Aachen: [6.08, 50.775], Antwerp: [4.40, 51.22], Liège: [5.57, 50.63], Emden: [7.21, 53.37], Knokke: [3.29, 51.35], Paris: [2.35, 48.85] },
  FR: { Luxembourg: [6.13, 49.61], Turin: [7.69, 45.07], Saarbrücken: [6.99, 49.24], Karlsruhe: [8.40, 49.01], Freiburg: [7.85, 47.99],
    Tournai: [3.39, 50.605], Maastricht: [5.69, 50.85], 'San Sebastián': [-1.98, 43.32], 'St Helier': [-2.10, 49.18], London: [-0.12, 51.50] },
} as const;

it.each(['NL', 'FR'] as const)('%s holds its own border towns and none of the cities across the border', country => {
  const held = (places: Record<string, readonly [number, number]>) =>
    Object.keys(places).filter(name => nearCountry(country, ...places[name]));
  expect(held(INSIDE[country])).toEqual(Object.keys(INSIDE[country]));
  expect(held(OUTSIDE[country])).toEqual([]);
});
