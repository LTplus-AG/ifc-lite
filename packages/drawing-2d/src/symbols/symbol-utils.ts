/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Utility functions for architectural symbol generation
 */

import type {
  ArchitecturalSymbol,
  OpeningInfo,
  Point2D,
  Bounds2D,
} from '../types.js';
import { DoorSymbolGenerator, type DoorSymbolResult } from './door-symbol.js';
import { WindowSymbolGenerator, type WindowSymbolResult } from './window-symbol.js';

/**
 * Generate a door symbol from opening info
 */
export function generateDoorSymbol(
  opening: OpeningInfo,
  bounds2D: Bounds2D,
  wallDirection: Point2D
): DoorSymbolResult {
  const generator = new DoorSymbolGenerator();
  return generator.generateFromOpening(opening, bounds2D, wallDirection);
}

/**
 * Generate a window symbol from opening info
 */
export function generateWindowSymbol(
  opening: OpeningInfo,
  bounds2D: Bounds2D,
  wallDirection: Point2D,
  wallThickness?: number
): WindowSymbolResult {
  const generator = new WindowSymbolGenerator();
  return generator.generateFromOpening(opening, bounds2D, wallDirection, wallThickness);
}

/**
 * Generate a stair arrow symbol
 */
export function generateStairArrow(
  position: Point2D,
  direction: 'up' | 'down',
  length: number,
  rotation: number = 0,
  riserCount?: number
): ArchitecturalSymbol {
  return {
    type: 'stair-arrow',
    position,
    rotation,
    scale: 1,
    parameters: {
      direction,
      length,
      riserCount,
    },
  };
}
