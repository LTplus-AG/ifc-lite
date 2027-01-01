/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

// Register before attaching to the scene so even the first failed tile is
// reported. A retired viewer must never invalidate the next study's context.
export function watchOsmFailures(
  tileset: Pick<import('cesium').Cesium3DTileset, 'tileFailed'>,
  lifetime: Pick<CesiumViewerLifetime, 'onRetire'>,
  warn: () => void,
) {
  lifetime.onRetire(tileset.tileFailed.addEventListener(warn));
}

/**
 * Add the 3D context tileset that a user's own ion token provides to the Cesium viewer. Returns
 * the created tileset so callers can toggle its shadow casting/receiving for
 * solar studies (`null` if none could be created).
 *
 * Flat imagery bases (`osm-map`, `custom`) and the user-supplied
 * `custom-3dtiles` source are NOT handled here: they are loaded inline in
 * `CesiumOverlay`'s init effect, where a failure can be surfaced as a visible
 * `basemapWarning` rather than swallowed by this function's catch-all. This
 * function owns only the two sources whose failure is non-fatal-by-design
 * (the caller surfaces missing OSM buildings so a study cannot mistake
 * a failed load for an unobstructed site).
 */
export async function addDataSourceLayer(
  Cesium: typeof import('cesium'),
  viewer: InstanceType<typeof import('cesium').Viewer>,
  dataSource: string,
  ionToken: string,
  lifetime: CesiumViewerLifetime,
  onOsmFailure: () => void,
  tokenIsCurrent: () => boolean = () => true,
): Promise<InstanceType<typeof import('cesium').Cesium3DTileset> | null> {
  // Ion is only for users who entered their own token. Terrain may have finished after retirement.
  if (!ionToken || !lifetime.isLive(viewer) || !tokenIsCurrent()) return null;
  try {
    switch (dataSource) {
      case 'osm-map':
      case 'custom':
      case 'custom-3dtiles': {
        // Handled inline in Effect 1 (imagery-only sources have no tileset;
        // custom-3dtiles needs the URL + warning wiring that only the
        // component has). Kept explicit so a future refactor that drops the
        // caller's guard fails visibly instead of falling through to the
        // photorealistic default below.
        return null;
      }
      case 'osm-buildings': {
        // OpenStreetMap Buildings — flat-shaded extruded footprints, the grey
        // massing context used for sun-path / overshadowing studies.
        const tileset = await Cesium.createOsmBuildingsAsync();
        if (!lifetime.isLive(viewer) || !tokenIsCurrent()) {
          tileset.destroy();
          return null;
        }
        watchOsmFailures(tileset, lifetime, onOsmFailure);
        viewer.scene.primitives.add(tileset);
        return tileset;
      }
      case 'google-photorealistic':
      default: {
        try {
          const tileset = await Cesium.createGooglePhotorealistic3DTileset();
          if (!lifetime.isLive(viewer) || !tokenIsCurrent()) {
            tileset.destroy();
            return null;
          }
          viewer.scene.primitives.add(tileset);
          return tileset;
        } catch (err) {
          if (!lifetime.isLive(viewer) || !tokenIsCurrent()) return null;
          console.warn('[CesiumOverlay] createGooglePhotorealistic3DTileset failed, falling back to Ion asset:', err);
          const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(2275207);
          if (!lifetime.isLive(viewer) || !tokenIsCurrent()) {
            tileset.destroy();
            return null;
          }
          viewer.scene.primitives.add(tileset);
          return tileset;
        }
      }
    }
  } catch (err) {
    console.warn('[CesiumOverlay] Failed to add data source:', dataSource, err);
    return null;
  }
}
