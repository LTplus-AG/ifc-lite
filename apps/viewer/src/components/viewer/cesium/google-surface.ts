/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

type Scene = import('cesium').Scene;

const nothing = () => undefined;
const refuse = () => { throw new Error('Google Maps: the picture of this globe cannot be exported'); };

/** What CesiumJS measures on the surface it draws. All of them find nothing here. */
const readers = {
  getHeight: nothing,
  updateHeight: () => () => {},
  sampleHeight: nothing,
  clampToHeight: nothing,
  pickPosition: nothing,
  pickPositionWorldCoordinates: nothing,
  pickFromRay: nothing,
  drillPickFromRay: () => [],
  pickFromRayMostDetailed: async () => undefined,
  drillPickFromRayMostDetailed: async () => [],
  sampleHeightMostDetailed: async (places: unknown[]) => places.map(nothing),
  clampToHeightMostDetailed: async (places: unknown[]) => places.map(nothing),
};

/**
 * Google allows its tiles to be looked at, not measured or copied. So on a globe that shows them no
 * height or position can be read from their surface, and the picture cannot be read either. A model is
 * placed by hand, and heights come from the open terrain (`ground-height.ts`). A change of the base map
 * builds a new globe, so nothing here is undone.
 */
export function closeGoogleGlobe({ scene, canvas }: { scene: Scene; canvas: HTMLCanvasElement }): void {
  Object.assign(scene, readers);
  Object.assign(canvas, { toDataURL: refuse, toBlob: refuse, captureStream: refuse });
}

/** A tileset can also be asked for heights itself. */
export function closeGoogleTiles(tileset: import('cesium').Cesium3DTileset): void {
  Object.assign(tileset, { getHeight: readers.getHeight, updateHeight: readers.updateHeight });
}
