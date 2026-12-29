/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cesium 3D Tiles overlay state slice.
 *
 * Manages the enabled/disabled state, selected data source, and Cesium ion
 * access token for the optional real-world 3D context overlay.
 *
 * Token resolution:
 *   1. User-provided override in localStorage
 *   2. Build-time default token via VITE_CESIUM_ION_TOKEN env var
 *   3. OpenStreetMap imagery when neither token is configured.
 */

import type { StateCreator } from 'zustand';
import { safeStorageGet, safeStorageSet } from '@/utils/safeStorage';
import type { MapConversion } from '@ifc-lite/parser';

import type { GroundHeight } from '@/lib/geo/ground-height';
import { isFeatureEnabled } from '@/lib/features';
import {
  decodeCustomBasemap,
  encodeCustomBasemap,
  type CustomBasemap,
} from '@/lib/geo/custom-basemap';
import { DEFAULT_GROUND_OPACITY, MIN_GROUND_OPACITY, MAX_GROUND_OPACITY } from '@/lib/geo/ground-xray';

import { placementTransformOf, type PlacementTransform } from '@/lib/geo/placement-draft';
import type { PlacementRotationPivot } from '@/lib/geo/placement-rotation';

export type CesiumDataSource = 'google-photorealistic' | 'osm-buildings' | 'osm-map' | 'custom' | 'custom-3dtiles';

export interface CesiumPlacementDraft extends PlacementTransform {
  rotationPivot?: PlacementRotationPivot;
  pickingRotationPivot?: boolean;
}

export interface CesiumSlice {
  // State
  /** Whether a loaded model (or user mutations) provide enough georeferencing to place in Cesium. */
  cesiumAvailable: boolean;
  cesiumEnabled: boolean;
  cesiumDataSource: CesiumDataSource;
  groundXrayEnabled: boolean;
  groundOpacity: number;
  /**
   * User-supplied XYZ tile basemap for the `'custom'` data source (#2685).
   * `null` when none is configured — the `'custom'` source is then unusable and
   * the picker says so rather than rendering an empty globe.
   */
  cesiumCustomBasemap: CustomBasemap | null;
  /**
   * User-supplied 3D Tiles tileset URL for the `'custom-3dtiles'` data
   * source (#3607) — e.g. Dutch 3D BAG/PDOK data. Same per-browser storage
   * reasoning as `cesiumCustomBasemap`. `null` when none is configured.
   */
  cesiumCustomTilesetUrl: string | null;
  /** Resolved Cesium ion access token (user override or build-time default). */
  cesiumIonToken: string;
  /** Terrain enabled (Cesium World Terrain). */
  cesiumTerrainEnabled: boolean;
  /** Orthometric ground height at the model position from the open terrain (metres); null = none. */
  cesiumTerrainHeight: number | null;
  /** Where that height comes from, or why there is none; null = not read yet. */
  cesiumTerrainSource: GroundHeight | null;
  /**
   * The ground height in the model's own height frame, for the "set
   * OrthogonalHeight" action: the same value, plus the geoid undulation where
   * the model's heights are ellipsoidal. null = none. (#1456)
   */
  cesiumTerrainSaveHeight: number | null;
  /** Model ID that the Cesium overlay is currently displaying. */
  cesiumSourceModelId: string | null;
  /**
   * When true, the model's authored `IfcMapConversion.OrthogonalHeight` is
   * treated as an ELLIPSOIDAL height and the EGM96 geoid correction is skipped.
   *
   * Default false: heights are orthometric per the IFC spec, so the geoid
   * undulation N is added to avoid the model sinking ~N below world terrain
   * (#1355). Only the rare file whose OrthogonalHeight is genuinely ellipsoidal
   * needs this turned on. It is the setting of the model the 3D world shows.
   */
  cesiumHeightsAreEllipsoidal: boolean;
  /** The models marked that way; a mark never carries over to another model (#14679). */
  cesiumEllipsoidalModelIds: ReadonlySet<string>;
  /**
   * User-selected federation anchor model.
   *
   * When multiple georeferenced models are loaded, federation alignment rebakes
   * every other model's geometry into this model's viewer-space frame so they
   * land in the right relative real-world positions. The Cesium bridge also
   * uses this model's IfcMapConversion to anchor the viewer→ECEF transform.
   *
   * `null` selects the default anchor (earliest `loadedAt` with a valid georef).
   * Setting an override fires a `RECOMPUTE_FEDERATION_ALIGNMENT` re-bake.
   */
  anchorModelIdOverride: string | null;
  /**
   * When true, the viewport renders a small XYZ triad + label at each loaded
   * model's true IFC (0,0,0) point — useful for debugging federation
   * alignment. Origin positions are derived from each model's IfcMapConversion
   * and the anchor's MapConversion, so the markers stay correct after re-aligns
   * and across cross-CRS reprojections.
   */
  showModelBasepoints: boolean;
  /** Terrain clip Y position in viewer space. When set, fragments below this Y are discarded. */
  cesiumTerrainClipY: number | null;
  /** Whether the GLB model has been loaded into Cesium (hides WebGPU overlay). */
  cesiumGlbLoaded: boolean;
  /** Whether the direct placement editor is active. */
  cesiumPlacementEditMode: boolean;
  /** Source model currently associated with the placement draft. */
  cesiumPlacementDraftModelId: string | null;
  /** Preview placement values shown in Cesium before applying to IFC georeference. */
  cesiumPlacementDraft: CesiumPlacementDraft | null;

  // Actions
  setCesiumAvailable: (available: boolean) => void;
  setCesiumEnabled: (enabled: boolean) => void;
  toggleCesium: () => void;
  setCesiumDataSource: (source: CesiumDataSource) => void;
  /** Save (or clear, with `null`) the custom XYZ basemap. Persists per browser. */
  setCesiumCustomBasemap: (basemap: CustomBasemap | null) => void;
  /** Save (or clear, with `null`) the custom 3D Tiles URL. Persists per browser. */
  setCesiumCustomTilesetUrl: (url: string | null) => void;
  setCesiumIonToken: (token: string) => void;
  setGroundXrayEnabled: (enabled: boolean) => void;
  setGroundOpacity: (opacity: number) => void;
  setCesiumTerrainEnabled: (enabled: boolean) => void;
  setCesiumTerrainHeight: (height: number | null) => void;
  setCesiumTerrainSource: (source: GroundHeight | null) => void;
  setCesiumTerrainSaveHeight: (height: number | null) => void;
  setCesiumSourceModelId: (modelId: string | null) => void;
  setCesiumHeightsAreEllipsoidal: (ellipsoidal: boolean) => void;
  setAnchorModelIdOverride: (modelId: string | null) => void;
  setShowModelBasepoints: (show: boolean) => void;
  toggleShowModelBasepoints: () => void;
  setCesiumTerrainClipY: (y: number | null) => void;
  setCesiumGlbLoaded: (loaded: boolean) => void;
  setCesiumPlacementEditMode: (enabled: boolean) => void;
  toggleCesiumPlacementEditMode: () => void;
  beginCesiumPlacementDraft: (
    modelId: string,
    conversion: Pick<MapConversion, 'eastings' | 'northings' | 'orthogonalHeight' | 'xAxisAbscissa' | 'xAxisOrdinate'>,
  ) => void;
  updateCesiumPlacementDraft: (values: Partial<CesiumPlacementDraft>) => void;
  resetCesiumPlacementDraft: () => void;
}

const STORAGE_KEY_ION_TOKEN = 'ifc-lite:cesium-ion-token';
const STORAGE_KEY_DATA_SOURCE = 'ifc-lite:cesium-data-source';
/**
 * The custom XYZ basemap is stored **per browser**, alongside the ion token and
 * the data-source choice above — not in the project.
 *
 * Reasoning (issue #2685): a tile URL is a property of the person viewing, not
 * of the building. It routinely embeds a personal API key, so a value that
 * travelled with a shared project would hand that key to everyone the project
 * reaches; and the project artifact here is an IFC file, which has no viewer
 * preference channel that inventing one for a basemap URL would be a
 * proportionate use of. The stored value is a single JSON object, so lifting it
 * into a project document later is an addition, not a migration.
 */
const STORAGE_KEY_CUSTOM_BASEMAP = 'ifc-lite:cesium-custom-basemap';
/** Same per-browser reasoning as {@link STORAGE_KEY_CUSTOM_BASEMAP} (#3607). */
const STORAGE_KEY_CUSTOM_TILESET_URL = 'ifc-lite:cesium-custom-tileset-url';

/**
 * Default Cesium ion token provided at build time.
 * Set via VITE_CESIUM_ION_TOKEN in .env or CI environment.
 * Optional for the open globe.
 *
 * NOTE: `import.meta.env` is undefined under the Vitest/Node test runner (the
 * Vite define plugin doesn't run there), so this module-top-level read would
 * crash with "Cannot read properties of undefined" — every viewer test imports
 * the store, which imports this slice. The optional chaining on `.env` keeps the
 * read safe in that environment. `import.meta.env` is typed via vite-env.d.ts so
 * no `as any` cast is needed. Do NOT drop the optional chaining.
 */
const DEFAULT_ION_TOKEN: string = import.meta.env?.VITE_CESIUM_ION_TOKEN ?? '';

function loadFromStorage(key: string, fallback: string): string {
  return safeStorageGet(key) ?? fallback;
}

function saveToStorage(key: string, value: string): void {
  safeStorageSet(key, value);
}

function removeFromStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    console.warn(`[cesium] failed to remove '${key}' from localStorage`, error);
  }
}

/** Open globe default (#14678): works worldwide without a Cesium ion token or API key. */
const FALLBACK_DATA_SOURCE: CesiumDataSource = 'osm-map';

// Cesium hosts both the photorealistic tiles and the OSM buildings on ion.
export function availableCesiumSource(source: CesiumDataSource, ionToken: string): CesiumDataSource {
  return !ionToken && (source === 'google-photorealistic' || source === 'osm-buildings')
    ? FALLBACK_DATA_SOURCE : source;
}

function loadCustomBasemap(): CustomBasemap | null {
  return decodeCustomBasemap(loadFromStorage(STORAGE_KEY_CUSTOM_BASEMAP, ''));
}

function loadCustomTilesetUrl(): string | null {
  return loadFromStorage(STORAGE_KEY_CUSTOM_TILESET_URL, '') || null;
}

function loadDataSource(): CesiumDataSource {
  const stored = loadFromStorage(STORAGE_KEY_DATA_SOURCE, FALLBACK_DATA_SOURCE);
  if (stored === 'osm-buildings' || stored === 'google-photorealistic') {
    return availableCesiumSource(stored, resolveIonToken());
  }
  // 'custom'/'custom-3dtiles' only survive a reload while their stored value
  // is still present; otherwise the overlay would come up on a source with
  // nothing behind it and render an empty globe.
  if (stored === 'custom' && loadCustomBasemap()) return 'custom';
  if (stored === 'custom-3dtiles' && loadCustomTilesetUrl()) return 'custom-3dtiles';
  return FALLBACK_DATA_SOURCE;
}

/** Resolve the Cesium ion token: user override > build-time default */
function resolveIonToken(): string {
  const userToken = loadFromStorage(STORAGE_KEY_ION_TOKEN, '');
  return userToken || DEFAULT_ION_TOKEN;
}

/**
 * Cross-slice surface CesiumSlice reaches into. Turning on the placement
 * editor explicitly enters Model for geometry editing (#9296).
 */
export interface CesiumCrossSliceState {
  enterModelWorkspace: () => boolean;
}

/** The ground height belongs to one position of one model. */
const NO_GROUND_HEIGHT = { cesiumTerrainHeight: null, cesiumTerrainSource: null, cesiumTerrainSaveHeight: null };

export const createCesiumSlice: StateCreator<CesiumSlice & CesiumCrossSliceState, [], [], CesiumSlice> = (set, get) => ({
  cesiumAvailable: false,
  cesiumEnabled: false,
  cesiumDataSource: loadDataSource(),
  groundXrayEnabled: false,
  groundOpacity: DEFAULT_GROUND_OPACITY,
  cesiumCustomBasemap: loadCustomBasemap(),
  cesiumCustomTilesetUrl: loadCustomTilesetUrl(),
  cesiumIonToken: resolveIonToken(),
  cesiumTerrainEnabled: true,
  cesiumTerrainHeight: null,
  cesiumTerrainSource: null,
  cesiumTerrainSaveHeight: null,
  cesiumSourceModelId: null,
  cesiumHeightsAreEllipsoidal: false,
  cesiumEllipsoidalModelIds: new Set(),
  anchorModelIdOverride: null,
  showModelBasepoints: false,
  cesiumTerrainClipY: null,
  cesiumGlbLoaded: false,
  cesiumPlacementEditMode: false,
  cesiumPlacementDraftModelId: null,
  cesiumPlacementDraft: null,
  // The world context streams imagery and terrain from an outside service; a host can switch that off (`lib/features`).
  setCesiumAvailable: (wanted) => set((s) => {
    const available = wanted && isFeatureEnabled('privacy.third-party');
    return s.cesiumAvailable === available ? s : { cesiumAvailable: available };
  }),
  setCesiumEnabled: (wanted) => set(() => {
    const enabled = wanted && isFeatureEnabled('privacy.third-party');
    // The model can move while the world is off, so its ground height is read again (#14679).
    return { cesiumEnabled: enabled, ...(enabled ? {} : NO_GROUND_HEIGHT) };
  }),
  toggleCesium: () => set((s) => ({
    cesiumEnabled: !s.cesiumEnabled && isFeatureEnabled('privacy.third-party'),
    ...(s.cesiumEnabled
      ? {
          ...NO_GROUND_HEIGHT,
          cesiumPlacementEditMode: false,
          cesiumPlacementDraftModelId: null,
          cesiumPlacementDraft: null,
        }
      : {}),
  })),
  setCesiumDataSource: (requested) => {
    const source = availableCesiumSource(requested, get().cesiumIonToken);
    saveToStorage(STORAGE_KEY_DATA_SOURCE, source);
    set({ cesiumDataSource: source });
  },
  setCesiumCustomBasemap: (basemap) => {
    if (basemap) {
      saveToStorage(STORAGE_KEY_CUSTOM_BASEMAP, encodeCustomBasemap(basemap));
      set({ cesiumCustomBasemap: basemap });
      return;
    }
    removeFromStorage(STORAGE_KEY_CUSTOM_BASEMAP);
    // Clearing the basemap must also leave the `'custom'` source, or the
    // overlay stays selected on a source with nothing to draw.
    //
    // DELEGATED to `setCesiumDataSource` rather than writing `cesiumDataSource`
    // here: that action also persists the choice, and anything added to it later
    // would silently not happen on this path.
    //
    // Ordered source-first so no observer ever sees the one inconsistent
    // intermediate state (`'custom'` selected with no basemap). Source-changed
    // with the old basemap still in state is a state the app is already fine in
    // — it is what picking another source from the menu does.
    if (get().cesiumDataSource === 'custom') get().setCesiumDataSource(FALLBACK_DATA_SOURCE);
    set({ cesiumCustomBasemap: null });
  },
  setCesiumCustomTilesetUrl: (url) => {
    if (url) {
      saveToStorage(STORAGE_KEY_CUSTOM_TILESET_URL, url);
      set({ cesiumCustomTilesetUrl: url });
      return;
    }
    removeFromStorage(STORAGE_KEY_CUSTOM_TILESET_URL);
    // Same delegation as `setCesiumCustomBasemap`: leave the `'custom-3dtiles'`
    // source when its URL is cleared, or the picker stays on a source with
    // nothing to load.
    if (get().cesiumDataSource === 'custom-3dtiles') get().setCesiumDataSource(FALLBACK_DATA_SOURCE);
    set({ cesiumCustomTilesetUrl: null });
  },
  setCesiumIonToken: (token) => {
    saveToStorage(STORAGE_KEY_ION_TOKEN, token);
    const resolved = token || DEFAULT_ION_TOKEN;
    const current = get().cesiumDataSource;
    const source = availableCesiumSource(current, resolved);
    if (source !== current) saveToStorage(STORAGE_KEY_DATA_SOURCE, source);
    set({ cesiumIonToken: resolved, cesiumDataSource: source });
  },
  setGroundXrayEnabled: (enabled) => set({ groundXrayEnabled: enabled }),
  setGroundOpacity: (opacity) => {
    if (!Number.isFinite(opacity)) return;
    set({ groundOpacity: Math.max(MIN_GROUND_OPACITY, Math.min(MAX_GROUND_OPACITY, Math.round(opacity))) });
  },
  setCesiumTerrainEnabled: (enabled) => set({ cesiumTerrainEnabled: enabled }),
  setCesiumTerrainHeight: (height) => set({ cesiumTerrainHeight: height }),
  setCesiumTerrainSource: (source) => set({ cesiumTerrainSource: source }),
  setCesiumTerrainSaveHeight: (height) => set({ cesiumTerrainSaveHeight: height }),
  setCesiumSourceModelId: (modelId) => set((s) => (s.cesiumSourceModelId === modelId ? {} : {
    cesiumSourceModelId: modelId,
    cesiumHeightsAreEllipsoidal: modelId !== null && s.cesiumEllipsoidalModelIds.has(modelId),
    ...NO_GROUND_HEIGHT,
  })),
  setCesiumHeightsAreEllipsoidal: (ellipsoidal) => set((s) => {
    const marked = new Set(s.cesiumEllipsoidalModelIds);
    if (s.cesiumSourceModelId !== null) marked[ellipsoidal ? 'add' : 'delete'](s.cesiumSourceModelId);
    return {
      cesiumHeightsAreEllipsoidal: ellipsoidal, cesiumEllipsoidalModelIds: marked,
      // The snap target is geoid-mode-dependent; drop the stale value so a snap
      // can't persist the old frame before the overlay recomputes it (#1456).
      cesiumTerrainSaveHeight: null,
    };
  }),
  setAnchorModelIdOverride: (modelId) => set({ anchorModelIdOverride: modelId }),
  setShowModelBasepoints: (show) => set({ showModelBasepoints: show }),
  toggleShowModelBasepoints: () => set((s) => ({ showModelBasepoints: !s.showModelBasepoints })),
  setCesiumTerrainClipY: (y) => set({ cesiumTerrainClipY: y }),
  setCesiumGlbLoaded: (loaded) => set({ cesiumGlbLoaded: loaded }),
  setCesiumPlacementEditMode: (enabled) => {
    // Placement is geometry editing and requires Model. Entry enforces the
    // role and entity rules; turning this sub-mode off leaves the workspace
    // open but clears its draft.
    if (!enabled) {
      set({ cesiumPlacementEditMode: false, cesiumPlacementDraftModelId: null, cesiumPlacementDraft: null });
      return;
    }
    if (get().enterModelWorkspace()) set({ cesiumPlacementEditMode: true });
  },
  toggleCesiumPlacementEditMode: () => get().setCesiumPlacementEditMode(!get().cesiumPlacementEditMode),
  beginCesiumPlacementDraft: (modelId, conversion) => set({
    cesiumPlacementDraftModelId: modelId,
    cesiumPlacementDraft: placementTransformOf(conversion),
  }),
  updateCesiumPlacementDraft: (values) => set((state) => ({
    cesiumPlacementDraft: state.cesiumPlacementDraft
      ? { ...state.cesiumPlacementDraft, ...values }
      : null,
  })),
  resetCesiumPlacementDraft: () => set({
    cesiumPlacementDraftModelId: null,
    cesiumPlacementDraft: null,
  }),
});
