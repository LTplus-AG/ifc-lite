/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Synchronous per-version entity table lookup shared by `./descendants.ts`
 * so importing `expandTypeNamesToDescendants` does not pull the Pset or
 * attribute tables from `./index.ts`. The compressed entity tables stay
 * available to synchronous callers and are decoded only on first use.
 */

import { getEntitiesIfc2x3 } from './generated/entities-ifc2x3.js';
import { getEntitiesIfc4Express } from './entities-ifc4-express.js';
import { getEntitiesIfc4x3 } from './generated/entities-ifc4x3.js';
import type { IfcEntityInfo, IfcSchemaVersion } from './types.js';

const ENTITIES_BY_VERSION: Record<IfcSchemaVersion, () => readonly IfcEntityInfo[]> = {
  IFC2X3: getEntitiesIfc2x3,
  IFC4: getEntitiesIfc4Express, // checked against IFC4 EXPRESS (#5204)
  IFC4X3: getEntitiesIfc4x3,
  // IFC4X3_ADD2 is the addendum-2 release of IFC4X3 — same entity list
  // for authoring purposes.
  IFC4X3_ADD2: getEntitiesIfc4x3,
};

export function entitiesForVersion(v: IfcSchemaVersion): readonly IfcEntityInfo[] {
  if (!Object.hasOwn(ENTITIES_BY_VERSION, v)) {
    throw new Error(`Unsupported IFC schema version: ${String(v)}`);
  }
  return ENTITIES_BY_VERSION[v]();
}
