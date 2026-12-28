/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types and cached symbolic-representation loader extracted from
 * `useDrawingGeneration.ts`.
 */

import type { MutableRefObject } from 'react';
import type { IfcSourceBytes } from '@ifc-lite/parser';
import type { SpatialHierarchy } from '@ifc-lite/data';
import type { Drawing2D, ProfileEntry } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import { getWholeSourceForWorker, parseProfilesFlat } from '@/lib/overlay-parse/index.js';
import { buildProfileEntries, warnAboutSkippedProfiles } from '@/lib/overlay-parse/profile-entries.js';
import type { TypeVisibilityGate } from '@/store/typeVisibilityFilter';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';
import { roomDrawingContextKey, roomDrawingSymbolic } from '@/lib/collab/room-drawing-symbolic';
import { drawingRenderShift } from './drawingRenderShift.js';

export interface DrawingSectionPlaneInput {
  axis: 'down' | 'front' | 'side';
  position: number;
  flipped: boolean;
  custom?: {
    normal:    [number, number, number];
    distance:  number;
    pickedAt:  [number, number, number];
    tangent:   [number, number, number];
    bitangent: [number, number, number];
  };
}

export interface DrawingDisplayOptionsInput {
  showHiddenLines: boolean;
  useSymbolicRepresentations: boolean;
  show3DOverlay: boolean;
  scale: number;
  showConstructionProjection: boolean | null;
  constructionProjectionDepth?: number | null;
}

export interface UseDrawingGenerationParams {
  geometryResult: GeometryResult | null | undefined;
  /**
   * `geometryResult` at this render's model placement, asked for when a cut starts. For a host that hands over the
   * unplaced geometry while no drawing view is open: a cut requested then still needs the placed one (#15204).
   */
  placeGeometry?: () => GeometryResult | null | undefined;
  // `spatialHierarchy` (optional — absent on cache-reopened models) backs the
  // current-floor projection scoping (issue #979 follow-up).
  ifcDataStore: { source: IfcSourceBytes; spatialHierarchy?: SpatialHierarchy } | null;
  /**
   * Section plane state. `custom` is the optional face-pick override
   * (issue #243); when set the cutter cuts on that arbitrary plane and
   * the cap basis flows from `custom.tangent`/`bitangent`.
   */
  sectionPlane: DrawingSectionPlaneInput;
  displayOptions: DrawingDisplayOptionsInput;
  /**
   * Class-level Visibility toggles (Spaces, Site, Virtual Elements, Spatial Zones,
   * Annotations); global (not 3D-only; see `drawingMeshFilter`, #2060). Openings
   * never reach the drawing; see drawing-2d `feature-elements.ts` (#12561).
   */
  typeVisibility: TypeVisibilityGate;
  combinedHiddenIds: Set<number>;
  combinedIsolatedIds: Set<number> | null;
  computedIsolatedIds?: Set<number> | null;
  models: Map<string, { id: string; visible: boolean; idOffset?: number }>;
  panelVisible: boolean;
  activeTool: string;
  drawing: Drawing2D | null;
  setDrawing: (d: Drawing2D | null, generatedAt?: UseDrawingGenerationParams['sectionPlane']) => void;
  setDrawingStatus: (s: 'idle' | 'generating' | 'ready' | 'error') => void;
  setDrawingProgress: (p: number, phase: string) => void;
  setDrawingError: (e: string | null) => void;
}

export interface UseDrawingGenerationResult {
  generateDrawing: (isRegenerate?: boolean) => Promise<void>;
  doRegenerate: () => Promise<void>;
  isRegenerating: boolean;
}

export interface DrawingSymbolicCacheEntry {
  lines: SymbolicDrawingLine[];
  entities: Set<number>;
  sourceId: string | null;
  useSymbolic: boolean;
}

export interface DrawingProfileCacheEntry {
  profiles: ProfileEntry[];
  sourceId: string | null;
}

export interface DrawingStoreyFloorsCacheEntry {
  floors: number[];
  elementToStorey: ReadonlyMap<number, number>;
}

/**
 * Parse or reuse cached symbolic representations for hybrid mode.
 * Symbolic lines are section-position-independent and keyed by source identity
 * plus the exact RTC parse frame.
 */
export async function resolveCachedSymbolicLines(params: {
  symbolicCacheRef: MutableRefObject<DrawingSymbolicCacheEntry | null>;
  modelCacheKey: string | null;
  useSymbolic: boolean;
  symbolicStore: { source: IfcSourceBytes } | null;
  drawingRtcContext: Parameters<typeof roomDrawingSymbolic>[1] | null;
  isRegenerate: boolean;
  setDrawingProgress: (p: number, phase: string) => void;
}): Promise<{ symbolicLines: SymbolicDrawingLine[]; entitiesWithSymbols: Set<number> }> {
  const {
    symbolicCacheRef,
    modelCacheKey,
    useSymbolic,
    symbolicStore,
    drawingRtcContext,
    isRegenerate,
    setDrawingProgress,
  } = params;
  let symbolicLines: SymbolicDrawingLine[] = [];
  let entitiesWithSymbols = new Set<number>();

  const cache = symbolicCacheRef.current;
  const cacheValid = cache &&
    cache.sourceId === modelCacheKey &&
    cache.useSymbolic === useSymbolic;

  // A null key means the legacy load has not published whether its mesh
  // frame is explicit or unavailable yet. Generate the cut without symbols
  // for now; the subscribed context transition schedules a clean retry.
  if (useSymbolic && modelCacheKey !== null) {
    if (cacheValid) {
      symbolicLines = cache.lines;
      entitiesWithSymbols = cache.entities;
    } else {
      try {
        if (!isRegenerate) {
          setDrawingProgress(5, 'Parsing symbolic representations...');
        }
        // Runs in the overlay worker so WASM memory is released on settle (#2183); `'all'` renders every product's plan symbol (#12671).
        const symbolic = await roomDrawingSymbolic(symbolicStore!, drawingRtcContext!);
        symbolicLines = symbolic.lines;
        entitiesWithSymbols = symbolic.entities;
        if (symbolic.complete && roomDrawingContextKey(symbolicStore!, drawingRtcContext!) === modelCacheKey) {
          symbolicCacheRef.current = {
            lines: symbolicLines,
            entities: entitiesWithSymbols,
            sourceId: modelCacheKey,
            useSymbolic,
          };
        }
      } catch (error) {
        console.warn('Symbolic parsing failed:', error);
        symbolicLines = [];
        entitiesWithSymbols = new Set<number>();
      }
    }
  } else if (!useSymbolic) {
    if (cache && cache.useSymbolic) {
      symbolicCacheRef.current = null;
    }
  }

  return { symbolicLines, entitiesWithSymbols };
}

/**
 * Extract or reuse cached extruded-solid profiles for plan-view construction
 * projection (#979). Typed arrays are JS-heap copies with no WASM view (#2183).
 */
export async function resolveCachedProfiles(params: {
  profileCacheRef: MutableRefObject<DrawingProfileCacheEntry | null>;
  profilesNeeded: boolean;
  projectionOn: boolean;
  ifcDataStore: { source: IfcSourceBytes } | null;
  modelCacheKey: string | null;
  coordinateInfo: GeometryResult['coordinateInfo'];
  isRegenerate: boolean;
  setDrawingProgress: (p: number, phase: string) => void;
}): Promise<ProfileEntry[]> {
  const {
    profileCacheRef,
    profilesNeeded,
    projectionOn,
    ifcDataStore,
    modelCacheKey,
    coordinateInfo,
    isRegenerate,
    setDrawingProgress,
  } = params;
  if (profilesNeeded && ifcDataStore?.source && modelCacheKey !== null) {
    const pcache = profileCacheRef.current;
    if (pcache && pcache.sourceId === modelCacheKey) return pcache.profiles;
    if (!isRegenerate) setDrawingProgress(10, 'Extracting profiles...');
    try {
      const flat = await parseProfilesFlat(getWholeSourceForWorker(ifcDataStore));
      // Profiles come back in UNSHIFTED WebGL world space, but the meshes
      // and the section position live in the render frame (issue #945 RTC /
      // large-coordinate shift). Subtract the same shift so projection lines
      // land on the cut geometry for georeferenced models — a no-op for
      // small-coordinate models (AC20). The WASM mesh path subtracts the RTC
      // offset in IFC Z-up then converts to Y-up via (x,y,z)→(x,z,−y), so
      // the Y-up shift is (rtc.x, rtc.z, −rtc.y); the TS path instead
      // subtracts `originShift`, already in Y-up. It stays main-side because
      // `coordinateInfo` is main-thread state the worker cannot see.
      const profiles = buildProfileEntries(flat, drawingRenderShift(coordinateInfo), 0);
      profileCacheRef.current = { profiles, sourceId: modelCacheKey };
      warnAboutSkippedProfiles(flat); // #3691-class silent-drop signal, one layer over
      return profiles;
    } catch (error) {
      // Degrade gracefully: the drawing still renders without projection.
      console.warn('Profile extraction failed:', error);
      return [];
    }
  }
  if (!projectionOn && profileCacheRef.current) profileCacheRef.current = null;
  return [];
}
