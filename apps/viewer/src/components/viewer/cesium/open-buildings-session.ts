/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';
import type { OpenBuildingsResult } from './open-buildings';

/** Moves shorter than this keep the buildings that are loaded, so that dragging a model does not reload them. */
const DEGREES_KEPT = 0.002;

export type OpenBuildingsPlace = { latitude: number; longitude: number };
export type OpenBuildingsLoader = (C: typeof import('cesium'), place: OpenBuildingsPlace, signal: AbortSignal) => Promise<OpenBuildingsResult | null>;

/** Loads Overture buildings around the model for one open-globe Cesium viewer without extra React effects. */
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
    private readonly onClearWarning?: () => void,
    private readonly load?: OpenBuildingsLoader,
  ) {
    lifetime.onRetire(() => {
      this.abort?.abort();
      this.abort = this.shown = this.place = null;
      this.credit = undefined;
    });
  }

  update(origin: OpenBuildingsPlace | null): void {
    const { viewer } = this.lifetime;
    if (!this.lifetime.isLive(viewer)) return;
    if (!origin) {
      this.clear();
      this.onClearWarning?.();
      return;
    }
    if (this.place && Math.abs(this.place.latitude - origin.latitude) < DEGREES_KEPT && Math.abs(this.place.longitude - origin.longitude) < DEGREES_KEPT) return;
    this.clear();
    const nextPlace: OpenBuildingsPlace = { latitude: origin.latitude, longitude: origin.longitude };
    const abort = new AbortController();
    this.place = nextPlace;
    this.abort = abort;
    void (async () => {
      const mod = await import('./open-buildings');
      const loaded = await (this.load ?? mod.loadOpenBuildings)(this.Cesium, nextPlace, abort.signal);
      if (abort.signal.aborted || !this.lifetime.isLive(viewer)) { loaded?.primitive.destroy(); return; }
      if (!loaded) {
        if (this.abort === abort) this.place = null;
        this.onIncomplete();
        return;
      }
      const shown = viewer.scene.primitives.add(loaded.primitive);
      this.shown = shown;
      this.tilesetRef.current = shown;
      viewer.creditDisplay.addStaticCredit(this.credit = mod.openBuildingsCredit(this.Cesium));
      viewer.scene.requestRender();
      if (loaded.complete) this.onClearWarning?.();
      else this.onIncomplete();
      this.onLoaded();
    })().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      if (this.abort === abort) this.place = null;
      console.warn('[globe] buildings unavailable:', error);
      this.onIncomplete();
    });
  }

  private clear(): void {
    this.abort?.abort();
    this.abort = this.place = null;
    const { viewer } = this.lifetime;
    if (this.shown && this.lifetime.isLive(viewer)) {
      if (this.tilesetRef.current === this.shown) this.tilesetRef.current = null;
      viewer.scene.primitives.remove(this.shown);
      if (this.credit) viewer.creditDisplay.removeStaticCredit(this.credit);
    }
    this.shown = null;
    this.credit = undefined;
  }
}
