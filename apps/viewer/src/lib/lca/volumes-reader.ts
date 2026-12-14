/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one seam between the LCA panel and per-element material volumes:
 * `@ifc-lite/parser`'s `extractMaterialVolumes` (#13363), read through the
 * model's edits. Elements it cannot resolve come back incomplete, and the
 * panel lists them as unquantified instead of pricing them at zero.
 */

import type { ElementVolumesInput } from '@ifc-lite/lca';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractMaterialVolumes, type IfcDataStore } from '@ifc-lite/parser';

export type ReadElementVolumes = (
  store: IfcDataStore,
  entityId: number,
  view: MutablePropertyView | null,
) => ElementVolumesInput;

export const readElementVolumes: ReadElementVolumes = (store, entityId, view) => extractMaterialVolumes(store, entityId, view);
