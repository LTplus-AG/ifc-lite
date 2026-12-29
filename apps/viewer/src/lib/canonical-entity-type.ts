/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';

/**
 * Canonical EXPRESS PascalCase lookup over `IFC_ENTITY_NAMES` (all bundled
 * IFC2X3, IFC4, and IFC4X3 entity names). Avoids pulling `@ifc-lite/parser`'s
 * full schema registries into cold viewer startup paths that only normalize
 * entity class strings.
 */
export function canonicalEntityType(type: string): string {
  if (type.length === 0) return type;
  const upper = type.toUpperCase();
  return Object.prototype.hasOwnProperty.call(IFC_ENTITY_NAMES, upper) ? IFC_ENTITY_NAMES[upper] : type;
}
