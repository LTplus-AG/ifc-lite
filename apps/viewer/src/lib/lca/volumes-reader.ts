/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one seam between the LCA panel and per-element material volumes.
 *
 * `@ifc-lite/parser`'s `extractMaterialVolumes` (#13363) returns this shape.
 * Until it lands, every element reads as incomplete, so the panel lists it as
 * unquantified instead of pricing it at zero.
 */

import type { ElementVolumesInput } from '@ifc-lite/lca';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

export type ReadElementVolumes = (
  store: IfcDataStore,
  entityId: number,
  view: MutablePropertyView | null,
) => ElementVolumesInput;

export const readElementVolumes: ReadElementVolumes = (_store, entityId) => ({
  entityId,
  elementVolume: null,
  associations: [],
  complete: false,
});
