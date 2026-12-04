/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import type { Quantity } from '@ifc-lite/data';
import type { ListDataProvider } from './types.js';

const OPENING_QUANTITY_SETS = {
  Qto_DoorBaseQuantities: ['IfcDoor', 'IfcDoorStandardCase'],
  Qto_WindowBaseQuantities: ['IfcWindow', 'IfcWindowStandardCase'],
} as const;
const OPENING_ATTRIBUTES = { Width: 'OverallWidth', Height: 'OverallHeight' } as const;

/**
 * `Qto_DoorBaseQuantities.Width` / `.Height` (and the window twins) when no
 * quantity set carries them. Most authoring tools write the opening's size
 * only as the native `OverallWidth` / `OverallHeight` attributes, so a Door or
 * Window Schedule read the quantity sets alone and left every cell blank. The
 * CLI schedule falls back the same way (#9354); an authored quantity always
 * wins, this runs only after the occurrence and its type came up empty.
 */
export function openingDimensionQuantity(
  entityId: number,
  qsetName: string,
  quantName: string,
  provider: ListDataProvider,
): Quantity | undefined {
  const classes: readonly string[] | undefined = (OPENING_QUANTITY_SETS as Record<string, readonly string[]>)[qsetName];
  const attribute = (OPENING_ATTRIBUTES as Record<string, string>)[quantName];
  if (!classes || !attribute || !classes.includes(provider.getEntityTypeName(entityId))) return undefined;
  const value = provider.getEntityNumericAttribute?.(entityId, attribute);
  return typeof value === 'number' && Number.isFinite(value) ? { name: quantName, type: QuantityType.Length, value } : undefined;
}
