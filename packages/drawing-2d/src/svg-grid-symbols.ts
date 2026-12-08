/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GridSymbol } from './grid-symbols.js';
import { gridSymbolLayerSvg } from './grid-symbols.js';
import { transformPoint, type Transform2D } from './svg-transform.js';
import { getLineStyle } from './styles.js';

/** The grid layer on the exporter's paper sheet: drawing metres through `transform` to millimetres. */
export function createGridSymbolLayer(symbols: readonly GridSymbol[], transform: Transform2D): string {
  return gridSymbolLayerSvg(symbols, (p) => transformPoint(p, transform), transform.scale, getLineStyle('projection').weight);
}
