/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pure leaf helpers shared by `georef/read.ts`, `georef/model-facts.ts`, and `georef/validate.ts`. */

import type { GeorefStorage } from './types.js';

export function storageForSchema(schema: string): GeorefStorage | null {
  if (schema === 'IFC2X3') return 'propertySets';
  if (schema === 'IFC4' || schema === 'IFC4X3') return 'entities';
  return null;
}

export function degreesOf(abscissa: number, ordinate: number): number {
  return (Math.atan2(ordinate, abscissa) * 180) / Math.PI;
}
