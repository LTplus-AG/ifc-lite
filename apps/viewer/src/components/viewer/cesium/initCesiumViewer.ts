/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cesium viewer construction, scene compositing defaults, and data-source /
 * basemap initialization, split out of `CesiumOverlay.tsx`.
 */

import type { Dispatch, SetStateAction } from 'react';
import {
  attachTileSuccessRetraction,
  classifyTileProviderError,
  toUrlTemplateProviderOptions,
  type CustomBasemap,
} from '@/lib/geo/custom-basemap';
import { refusal, type Refusal } from '@/lib/refusal';
import { toast } from '@/components/ui/toast-store';
import { resolve } from '@/i18n/registry';
import { tilesetLoadErrorMessage } from '@/lib/geo/custom-3dtiles';
import { availableCesiumSource, type CesiumDataSource } from '@/store/slices/cesiumSlice';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';
import { createOsmBaseMap, creditLink, onScreenCredit, setCesiumMark } from './base-map-credit';
import { createOpenGround } from './open-ground';
import { arcgisKey, createSatelliteTiles } from './satellite-images';

export interface SetupCesiumDataSourceParams {
  Cesium: typeof import('cesium');
  viewer: InstanceType<typeof import('cesium').Viewer>;
  lifetime: CesiumViewerLifetime;
  dataSource: CesiumDataSource;
  /** The user's own token, or empty: then nothing here may use an ion service. */
  ionToken?: string;
  customBasemap: CustomBasemap | null;
  customTilesetUrl: string | null;
  isCancelled: () => boolean;
  onBasemapWarning: Dispatch<SetStateAction<Refusal | null>>;
  onTileset: (tileset: { shadows?: unknown } | null) => void;
  onBasemapErrorListener: (remove: () => void) => void;
}

/** Where the attribution line and its popup go when something covers Cesium's own container. */
export interface CreditHosts {
  line: HTMLElement;
  popup: HTMLElement;
}

/**
 * Hand CesiumJS the user's ion token, or none, and construct the Viewer instance
 * configured for transparent WebGPU compositing.
 */
export function createCesiumViewer(
  Cesium: typeof import('cesium'),
  container: HTMLElement,
  ionToken: string,
  credits?: CreditHosts,
): InstanceType<typeof import('cesium').Viewer> {
  // Without the user's own token this must be empty: CesiumJS brings one of its own.
  Cesium.Ion.defaultAccessToken = ionToken;
  setCesiumMark(Cesium, ionToken !== '');

  return new Cesium.Viewer(container, {
    animation: false,
    baseLayerPicker: false,
    fullscreenButton: false,
    geocoder: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    selectionIndicator: false,
    timeline: false,
    navigationHelpButton: false,
    navigationInstructionsInitiallyVisible: false,
    // Cesium ion and the map providers require visible attribution whose links work.
    ...(credits && { creditContainer: credits.line, creditViewport: credits.popup }),
    msaaSamples: 1,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    baseLayer: false,
  });
}

/**
 * Disable Cesium's built-in camera controls, enable terrain depth testing,
 * and apply transparent compositing defaults.
 */
export function configureCesiumScene(
  Cesium: typeof import('cesium'),
  viewer: InstanceType<typeof import('cesium').Viewer>,
): void {
  // IFC viewer owns input; Cesium camera controls stay disabled.
  const scene = viewer.scene;
  const sscc = scene.screenSpaceCameraController;
  sscc.enableInputs = false;
  sscc.enableRotate = false;
  sscc.enableTranslate = false;
  sscc.enableZoom = false;
  sscc.enableTilt = false;
  sscc.enableLook = false;
  sscc.enableCollisionDetection = false;
  sscc.minimumZoomDistance = 0;
  sscc.maximumZoomDistance = Infinity;
  // Enable depth testing so the model (and other objects) get clipped
  // by terrain — prevents seeing underground portions.
  scene.globe.depthTestAgainstTerrain = true;

  // Disable skybox/atmosphere/fog for transparent compositing.
  // (The Environment panel's Sky toggle re-enables atmosphere/sun/fog
  // via Effect 4b.)
  if (scene.skyBox) scene.skyBox.show = false;
  if (scene.sun) scene.sun.show = false;
  if (scene.moon) scene.moon.show = false;
  if (scene.skyAtmosphere) scene.skyAtmosphere.show = false;
  scene.fog.enabled = false;
  scene.globe.showGroundAtmosphere = false;
  scene.backgroundColor = Cesium.Color.TRANSPARENT;
  scene.globe.baseColor = Cesium.Color.TRANSPARENT;
}

/** Text from a service, safe inside a credit, which CesiumJS reads as HTML. */
const asHtml = (text: string): string => {
  const holder = document.createElement('span');
  holder.textContent = text;
  return holder.innerHTML;
};

/** The open ground, with sharp satellite images close up where the deployment has a key for them. */
function createGround(
  Cesium: typeof import('cesium'),
  viewer: InstanceType<typeof import('cesium').Viewer>,
  lifetime: CesiumViewerLifetime,
) {
  const host = lifetime.host(), key = arcgisKey();
  return createOpenGround(Cesium, {
    ...host,
    satellite: key ? createSatelliteTiles(key, {
      signal: host.signal,
      onShown: (credit) => {
        if (host.signal.aborted) return;
        viewer.creditDisplay.addStaticCredit(onScreenCredit(Cesium, `${creditLink('https://www.esri.com/', 'Powered by Esri')} · ${asHtml(credit)}`));
      },
      onRefused: (reason) => toast.persistentInfo(resolve(`cesiumGeo.satellite.${reason}`)),
    }) : undefined,
  });
}

/**
 * Configure the globe/imagery/custom-tileset layer for the selected Cesium data
 * source, preserving cancellation and viewer-lifetime guards across async loads.
 */
export async function setupCesiumDataSource({
  Cesium,
  viewer,
  lifetime,
  dataSource: requestedSource,
  ionToken = '',
  customBasemap,
  customTilesetUrl,
  isCancelled,
  onBasemapWarning,
  onTileset,
  onBasemapErrorListener,
}: SetupCesiumDataSourceParams): Promise<void> {
  const scene = viewer.scene;

  const dataSource = availableCesiumSource(requestedSource, ionToken);
  if (dataSource === 'osm-map') {
    // Plain OpenStreetMap slippy map: a simple, uncluttered flat base
    // map (no satellite imagery, no 3D massing) for users who find the
    // photorealistic globe overwhelming (#1744). The globe drapes the
    // OSM tiles (over terrain when enabled) and receives cast shadows.
    scene.globe.show = true;
    scene.globe.shadows = Cesium.ShadowMode.RECEIVE_ONLY;
    try {
      const osm = createOsmBaseMap(Cesium);
      if (!isCancelled()) viewer.imageryLayers.addImageryProvider(osm);
    } catch (e) { console.warn('[CesiumOverlay] OSM base map unavailable:', e); }
  } else if (dataSource === 'custom') {
    // User-supplied XYZ tile template (#2685). Same globe treatment as
    // the OSM map: the imagery IS the context, draped over terrain.
    scene.globe.show = true;
    scene.globe.shadows = Cesium.ShadowMode.RECEIVE_ONLY;
    if (!customBasemap) {
      // Reachable only if the picker and the stored basemap disagree; the
      // globe would otherwise come up blank with no explanation.
      onBasemapWarning(refusal('cesiumGeo.overlay.noCustomBasemapWarning'));
    } else {
      try {
        const options = toUrlTemplateProviderOptions(customBasemap);
        const provider = new Cesium.UrlTemplateImageryProvider({
          ...options,
          credit: onScreenCredit(Cesium, options.credit),
        });
        // The failure this catches is the one that otherwise looks like
        // nothing: a server without `Access-Control-Allow-Origin` never
        // produces a response, so Cesium reports a RequestErrorEvent with
        // no `statusCode` and the globe just stays empty. Cesium retries
        // and re-raises per tile, so the listener fires repeatedly —
        // setting the same string is a no-op for React.
        //
        // `!isCancelled()` for the same reason the `addImageryProvider` line
        // below has it. Cesium frees a tile's texture on teardown but
        // never cancels the in-flight request, and `viewer.destroy()`
        // does not clear this listener array — so a provider belonging to
        // an already-destroyed viewer can still raise, and warn about a
        // basemap the user has since switched away from. Pick Custom with
        // a slow host, switch to OSM Map inside the connect timeout, and
        // BROWSER_ACCESS_BLOCKED lands on top of a working OSM globe.
        //
        // The unsubscribe Cesium returns is kept rather than discarded,
        // so the listener's lifetime is the EFFECT's rather than the
        // provider's — the flag alone would leave a dead listener holding
        // this closure for as long as the provider lives.
        onBasemapErrorListener(provider.errorEvent.addEventListener(
          (event: unknown) => {
            const message = classifyTileProviderError(event);
            if (message && !isCancelled()) onBasemapWarning(message);
          },
        ));
        // …and this is how it goes away again: a single transient failure
        // must not leave the banner up forever over a working basemap.
        //
        // Guarded too, and this one matters more than the listener,
        // because it RETRACTS. Switch away from a slow custom basemap to
        // a different one that genuinely is CORS-blocked, and a late tile
        // from the destroyed provider would clear the new basemap's
        // legitimate warning — leaving a blank globe with nothing on
        // screen, the exact failure this feature exists to eliminate.
        // The wrapper is left on the dead provider; only its effect on
        // this component's state is cut, which is all that outlives the
        // provider anyway.
        attachTileSuccessRetraction(provider, (update) => {
          if (!isCancelled()) onBasemapWarning(update);
        });
        if (!isCancelled()) viewer.imageryLayers.addImageryProvider(provider);
      } catch (e) {
        console.warn('[CesiumOverlay] Custom basemap unavailable:', e);
        // Same effect, same hole: the constructor can throw after a
        // teardown that already cleared the banner.
        if (!isCancelled()) onBasemapWarning(refusal('cesiumGeo.overlay.customBasemapUnavailable'));
      }
    }
  } else if (dataSource === 'custom-3dtiles') {
    // User-supplied 3D Tiles tileset (#3607) — e.g. Dutch 3D BAG/PDOK
    // data. Cesium's own loader handles both 3D Tiles 1.0 (B3DM) and
    // 1.1 (glTF) content, so there is no version branch here. Globe
    // stays visible (RECEIVE_ONLY shadows), same as OSM Buildings: an
    // arbitrary building-massing tileset — the common case for this
    // format — has no ground of its own, unlike Google Photorealistic.
    scene.globe.show = true;
    scene.globe.shadows = Cesium.ShadowMode.RECEIVE_ONLY;
    if (!customTilesetUrl) {
      // Reachable only if the picker and the stored URL disagree; the
      // globe would otherwise come up blank with no explanation.
      onBasemapWarning(refusal('cesiumGeo.overlay.noCustomTilesetWarning'));
    } else {
      try {
        const tileset = await Cesium.Cesium3DTileset.fromUrl(customTilesetUrl);
        // `!isCancelled()`: a bad host can take a while to fail (or a slow
        // one to succeed), and the user may have switched sources by
        // then — same guard as the custom XYZ basemap above.
        if (!isCancelled() && lifetime.isLive(viewer)) {
          viewer.scene.primitives.add(tileset);
          onTileset(tileset);
        } else {
          // `fromUrl` already resolved a real tileset by the time the
          // effect was cancelled -- it is never added to any scene's
          // primitives, so nothing else will ever call `.destroy()` on
          // it. Cesium3DTileset's own docs are explicit that this is
          // required "for the explicit release of WebGL resources,
          // instead of relying on the garbage collector"; skipping it
          // here leaked the tileset's in-flight requests and any
          // resources already allocated for its root tile on every
          // source switch made before a slow custom URL resolved.
          tileset.destroy();
        }
      } catch (e) {
        console.warn('[CesiumOverlay] Custom 3D Tiles URL failed to load:', customTilesetUrl, e);
        if (!isCancelled()) onBasemapWarning(tilesetLoadErrorMessage(e));
      }
    }
  } else if (dataSource === 'osm-buildings') {
    // Buildings around the model: they stand on the globe, which receives
    // their cast shadows during a sun study.
    scene.globe.show = true;
    scene.globe.shadows = Cesium.ShadowMode.RECEIVE_ONLY;
    try {
      const imagery = ionToken ? await Cesium.createWorldImageryAsync() : createGround(Cesium, viewer, lifetime);
      if (!isCancelled()) viewer.imageryLayers.addImageryProvider(imagery);
    } catch (err) {
      // Not fatal: the buildings layer still renders without imagery.
      // Logged rather than swallowed so a failing imagery endpoint is
      // diagnosable instead of presenting as an unexplained grey globe.
      console.warn('[CesiumOverlay] world imagery unavailable, buildings still render', err);
    }
  } else {
    // Photorealistic tiles bring their own ground; the globe would
    // z-fight underneath them.
    scene.globe.show = false;
  }
}
