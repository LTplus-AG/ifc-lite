/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replace the WebGL viewer and network-backed Cesium services under `tsx --test`.
 *
 * `new Cesium.Viewer(...)` builds a `Scene`, which builds a `Context`, which
 * calls `canvas.getContext('webgl2')`. happy-dom has no WebGL, so the
 * constructor throws `RuntimeError: The browser does not support WebGL` and
 * every `CesiumOverlay` init dies in the outer catch before reaching a single
 * line of the code a test would want to exercise. That constructor is the
 * whole wall: the rest of Cesium — `Event`, `Color`, `ShadowMode`, the
 * imagery providers — is plain JavaScript that imports and runs fine.
 *
 * So this module re-exports the real `cesium` except for the stand-ins below.
 * `resolve` in `vite-module-hooks-impl.mjs` points the bare `cesium`
 * specifier here, which reaches precisely one runtime import in the whole app
 * (`components/viewer/cesium/cesium-module.ts`); every other mention of
 * `cesium` in `apps/viewer/src` is a `typeof import('cesium')` type position
 * and is erased before Node sees it.
 *
 * **The stubs are deliberately small and honest.** `StubViewer` carries the
 * properties `CesiumOverlay`'s init routine actually assigns and nothing more;
 * a test that needs real scene behaviour needs a browser, not a bigger stub
 * here. Growing this file until it pretends to be Cesium would make it
 * load-bearing for code it does not model, which is the failure the
 * `store-fixture.ts` header warns about in the same words.
 *
 * `errorEvent` is a REAL `Cesium.Event`, not a hand-rolled emitter: the
 * behaviour under test in `CesiumOverlay.teardown.test.tsx` is whether the
 * component detaches its listener, and `numberOfListeners` /
 * `addEventListener`'s returned remover are precisely the Cesium semantics
 * that answer it.
 */

import { Event as CesiumEvent } from 'cesium';

export * from 'cesium';

/** A tile request handed back by {@link StubUrlTemplateImageryProvider}. */
export interface StubTileRequest {
  promise: Promise<unknown>;
  resolve: (value?: unknown) => void;
  reject: (reason?: unknown) => void;
}

function defer<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (r?: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (r?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/**
 * Stands in for `UrlTemplateImageryProvider`. The real one would work under
 * Node, but its `requestImage` goes to the network — and the retraction path
 * (`attachTileSuccessRetraction`) is defined by what that promise DOES, so a
 * test needs to settle it by hand rather than wait on a host.
 */
export class UrlTemplateImageryProvider {
  readonly options: unknown;
  readonly errorEvent = new CesiumEvent();
  readonly ready = true;
  /** Every request this provider has been asked for, newest last. */
  readonly requests: StubTileRequest[] = [];

  constructor(options: unknown) {
    this.options = options;
    stubProviders.push(this);
  }

  requestImage(): Promise<unknown> {
    const d = defer<unknown>();
    this.requests.push(d);
    return d.promise;
  }
}

/** Every {@link UrlTemplateImageryProvider} constructed since the last reset. */
export const stubProviders: UrlTemplateImageryProvider[] = [];

/** Every {@link Viewer} constructed since the last reset. */
export const stubViewers: StubViewer[] = [];

/**
 * `CesiumTerrainProvider.fromIonAssetId` is left DEFERRED on purpose: it is
 * the one `await` in `CesiumOverlay`'s init that sits between "the basemap
 * provider exists and its error listener is attached" and `setStatus('ready')`.
 * Parking the init there is how a test observes the loading banner and the
 * basemap warning on screen at the same time — the state the banner-stacking
 * fix exists for. Resolve or reject it to let init continue.
 */
export const CesiumTerrainProvider = {
  fromIonAssetId(): Promise<unknown> {
    const d = defer<unknown>();
    pendingTerrain.push(d);
    return d.promise;
  },
};

// Both terrain entry points must be observable without reaching the network (#14678).
export const createWorldTerrainAsync = CesiumTerrainProvider.fromIonAssetId;

/** Outstanding ion terrain requests, including createWorldTerrainAsync. */
export const pendingTerrain: Array<{ promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (r?: unknown) => void }> = [];

/** A pending `Cesium3DTileset.fromUrl(...)` call (#3607). */
export interface StubTilesetRequest {
  url: string;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

/** Every {@link Cesium3DTileset.fromUrl} call since the last reset, newest last. */
export const pendingCustomTilesets: StubTilesetRequest[] = [];

// Let a keyed placement scene open offline. Tests spy on the retry and
// search methods so a forbidden request fails without network access (#14678).
export async function createGooglePhotorealistic3DTileset() {
  return { destroy() {} };
}

export class IonGeocoderService {
  async geocode() { return []; }
}

/**
 * Stands in for `Cesium3DTileset.fromUrl` — the real one fetches a live
 * tileset.json over the network, which this environment cannot do. Kept
 * outstanding until a test resolves or rejects it, the same shape as
 * {@link CesiumTerrainProvider.fromIonAssetId}.
 */
export const Cesium3DTileset = {
  async fromIonAssetId() { return { destroy() {} }; },
  fromUrl(url: string): Promise<unknown> {
    const d = defer<unknown>();
    pendingCustomTilesets.push({ url, resolve: d.resolve, reject: d.reject });
    return d.promise;
  },
};

interface StubGlobe {
  translucency: { enabled: boolean; frontFaceAlpha: number; backFaceAlpha: number };
  show: boolean;
  shadows: unknown;
  depthTestAgainstTerrain: boolean;
  showGroundAtmosphere: boolean;
  baseColor: unknown;
}

/** The subset of `Viewer` that `CesiumOverlay`'s init routine touches. */
export class StubViewer {
  destroyed = false;
  terrainProvider: unknown = null;
  readonly canvas = document.createElement('canvas');
  readonly imageryProviders: unknown[] = [];
  readonly imageryLayers = {
    addImageryProvider: (provider: unknown) => { this.imageryProviders.push(provider); return provider; },
  };
  /** Every primitive (tileset) added via `scene.primitives.add`, newest last. */
  readonly addedPrimitives: unknown[] = [];
  readonly scene = {
    screenSpaceCameraController: {
      enableInputs: true, enableRotate: true, enableTranslate: true, enableZoom: true,
      enableTilt: true, enableLook: true, enableCollisionDetection: true,
      minimumZoomDistance: 0, maximumZoomDistance: Infinity,
    },
    globe: {
      translucency: { enabled: false, frontFaceAlpha: 1, backFaceAlpha: 1 },
      show: true, shadows: null, depthTestAgainstTerrain: false,
      showGroundAtmosphere: true, baseColor: null,
    } as StubGlobe,
    skyBox: { show: true },
    sun: { show: true },
    moon: { show: true },
    skyAtmosphere: { show: true },
    fog: { enabled: true },
    backgroundColor: null as unknown,
    primitives: { add: (p: unknown) => { this.addedPrimitives.push(p); return p; } },
    // Called once the overlay reaches `status === 'ready'` (`useCesiumSolar`,
    // `useCesiumCameraSync`); a no-op here since this stub renders nothing.
    requestRender: () => {},
  };

  constructor(readonly container: HTMLElement, readonly options?: unknown) {
    stubViewers.push(this);
  }

  destroy(): void { this.destroyed = true; }
}

export { StubViewer as Viewer };

/** Drop everything the stubs recorded. Call from `beforeEach`. */
export function resetCesiumStub(): void {
  stubProviders.length = 0;
  stubViewers.length = 0;
  pendingTerrain.length = 0;
  pendingCustomTilesets.length = 0;
}
