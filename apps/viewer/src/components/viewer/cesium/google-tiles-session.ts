/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { googleMapsKey } from '@/lib/geo/google-maps-key';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';
import { closeGoogleGlobe, closeGoogleTiles } from './google-surface';
import { forgetGoogleRoot, GoogleTilesError, googleRootExpired, lacksGoogleTiles, loadGoogleTiles, recordRichGoogleTile, tileRefused, type ObservedGoogleTile } from './google-tiles';

/** So many tiles may fail before the first one arrives. */
const FAILURES_ALLOWED = 3;

export interface GoogleTilesSession {
  Cesium: typeof import('cesium');
  lifetime: CesiumViewerLifetime;
  /** Shared with the solar study, which sets the shadows of whatever stands around the model. */
  tilesetRef: RefObject<{ shadows?: unknown } | null>;
  /** Where the model stands, once that is known. */
  origin: () => { latitude: number; longitude: number; height: number } | null;
  onLoaded: () => void;
}

type Reason = 'limit' | 'unavailable' | 'noData' | 'surroundings';

/**
 * Google's tiles on one globe. When they cannot be shown, the open globe takes over with one notice.
 * Choosing Google again asks it again.
 */
export function startGoogleTiles({ Cesium: C, lifetime, tilesetRef, origin, onLoaded }: GoogleTilesSession): void {
  const { viewer } = lifetime, key = googleMapsKey();
  if (!key) return;
  closeGoogleGlobe(viewer);
  let over = false;
  lifetime.onRetire(() => { over = true; });

  const giveUp = (reason: Reason) => {
    if (over) return;
    over = true;
    if (!showsGoogleMaps(useViewerStore.getState())) return;
    useViewerStore.setState({ cesiumDataSource: 'osm-buildings' });
    toast.persistentInfo(resolve(`cesiumGeo.google.${reason}`));
  };

  const show = async () => {
    const tileset = await loadGoogleTiles(C, key);
    if (over || !lifetime.isLive(viewer)) { tileset.destroy(); return; }
    closeGoogleTiles(tileset);
    const observedRichTiles: ObservedGoogleTile[] = [];
    let arrived = false, failed = 0;
    tileset.tileLoad.addEventListener((tile?: import('cesium').Cesium3DTile) => {
      arrived = true;
      if (over || tilesetRef.current !== tileset) return;
      recordRichGoogleTile(observedRichTiles, C, tile);
    });
    tileset.tileFailed.addEventListener(({ message }: { message: string }) => {
      if (over || tilesetRef.current !== tileset) return;
      const refused = tileRefused(message);
      if (refused && googleRootExpired()) {
        // An open page outlived its permission. A new one replaces the tiles.
        forgetGoogleRoot();
        tilesetRef.current = null;
        viewer.scene.primitives.remove(tileset);
        void show().catch(fail);
      } else if (refused || (!arrived && ++failed >= FAILURES_ALLOWED)) giveUp('unavailable');
    });
    tileset.allTilesLoaded.addEventListener(() => {
      const place = origin();
      if (place && lacksGoogleTiles(C, tileset, C.Cartesian3.fromDegrees(place.longitude, place.latitude, place.height), observedRichTiles)) giveUp('noData');
    });
    tilesetRef.current = viewer.scene.primitives.add(tileset);
    viewer.scene.requestRender();
    onLoaded();
  };
  const fail = (error: unknown) => {
    if (!over) console.warn('[globe] Google tiles unavailable:', error);
    giveUp(error instanceof GoogleTilesError ? error.refusal : 'unavailable');
  };

  // Loaded surroundings are another provider's map, and stand in the same picture.
  const surrounded = () => useViewerStore.getState().siteContextModels.size > 0;
  if (surrounded()) { giveUp('surroundings'); return; }
  lifetime.onRetire(useViewerStore.subscribe(() => { if (surrounded()) giveUp('surroundings'); }));
  void show().catch(fail);
}
