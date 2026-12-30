/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

/** Moves shorter than this keep the buildings that are loaded, so that dragging a model does not reload them. */
const DEGREES_KEPT = 0.002;

export interface OpenBuildingsPlace {
  latitude: number;
  longitude: number;
}

/**
 * Loads Overture buildings around the model for one open-globe Cesium viewer.
 * Bound to the viewer's lifetime so teardown and source switches abort any
 * in-flight download without adding React effects.
 */
export class OpenBuildingsSession {
  private place: OpenBuildingsPlace | null = null;
  private abort: AbortController | null = null;
  private shown: import('cesium').Primitive | null = null;
  private credit: import('cesium').Credit | undefined;

  constructor(
    private readonly Cesium: typeof import('cesium'),
    private readonly lifetime: CesiumViewerLifetime,
    private readonly tilesetRef: RefObject<{ shadows?: unknown } | null>,
    private readonly onLoaded: () => void,
    private readonly onIncomplete: () => void,
  ) {
    lifetime.onRetire(() => {
      this.abort?.abort();
      this.abort = null;
      this.shown = null;
      this.credit = undefined;
      this.place = null;
    });
  }

  update(origin: OpenBuildingsPlace | null): void {
    const { viewer } = this.lifetime;
    if (!this.lifetime.isLive(viewer)) return;
    if (!origin) {
      this.clear();
      return;
    }
    if (
      this.place &&
      Math.abs(this.place.latitude - origin.latitude) < DEGREES_KEPT &&
      Math.abs(this.place.longitude - origin.longitude) < DEGREES_KEPT
    ) {
      return;
    }
    this.clear();
    const nextPlace: OpenBuildingsPlace = { latitude: origin.latitude, longitude: origin.longitude };
    this.place = nextPlace;
    const abort = new AbortController();
    this.abort = abort;
    void (async () => {
      const { loadOpenBuildings, openBuildingsCredit } = await import('./open-buildings');
      const buildings = await loadOpenBuildings(this.Cesium, nextPlace, abort.signal);
      if (abort.signal.aborted || !this.lifetime.isLive(viewer)) {
        buildings?.destroy();
        return;
      }
      if (!buildings) {
        this.onIncomplete();
        return;
      }
      const shown = viewer.scene.primitives.add(buildings);
      this.shown = shown;
      this.tilesetRef.current = shown;
      this.credit = openBuildingsCredit(this.Cesium);
      viewer.creditDisplay.addStaticCredit(this.credit);
      viewer.scene.requestRender();
      this.onLoaded();
    })().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      console.warn('[globe] buildings unavailable:', error);
      this.onIncomplete();
    });
  }

  private clear(): void {
    this.abort?.abort();
    this.abort = null;
    this.place = null;
    const { viewer } = this.lifetime;
    if (!this.shown || !this.lifetime.isLive(viewer)) {
      this.shown = null;
      this.credit = undefined;
      return;
    }
    if (this.tilesetRef.current === this.shown) this.tilesetRef.current = null;
    viewer.scene.primitives.remove(this.shown);
    if (this.credit) viewer.creditDisplay.removeStaticCredit(this.credit);
    this.shown = null;
    this.credit = undefined;
  }
}
