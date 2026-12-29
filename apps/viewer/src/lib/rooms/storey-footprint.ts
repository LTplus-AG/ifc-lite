/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Viewer runtime adapter for the canonical native Room footprint policy. */
import { SpacePlateHandle } from '@ifc-lite/wasm';
import { editError, editRefusal } from '@/lib/space-edit-error';
import { storeyFootprintFaceInStore } from '../../../../../packages/create/src/in-store/room-footprint-native.js';
import type { LayoutFace, RoomPlateFactory } from '../../../../../packages/create/src/in-store/room-layout-core.js';
import type { WallRect } from '@/lib/wall-rects-from-meshes';
export { exteriorPerimeter, perimeterWalls } from '../../../../../packages/create/src/in-store/room-footprint-native.js';

/** Throws a translated reason when the storey's outline would have too many corners. */
export function storeyFootprintFace(walls: readonly WallRect[], weld: number, factory: RoomPlateFactory = SpacePlateHandle): LayoutFace | null {
  try {
    return storeyFootprintFaceInStore(factory, walls, weld);
  } catch (error) {
    throw editError(error).code === 'TooManyVertices' ? new Error(editRefusal(error)) : error;
  }
}
