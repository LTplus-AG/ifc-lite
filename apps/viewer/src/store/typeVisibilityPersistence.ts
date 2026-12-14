/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type Visibility and Model/Types view-mode persistence defaults.
 */

import type { TypeVisibility } from './types.js';

/**
 * localStorage keys for the type-visibility toggles. Each maps to a
 * single boolean preference; same persistence pattern as
 * `MERGE_LAYERS_STORAGE_KEY` (`'true'` / `'false'` string, anything
 * else falls back to the semantic default). One key per toggle so a
 * user can clear an individual preference without nuking the rest.
 */
export const TYPE_VISIBILITY_STORAGE_KEYS = {
  spaces:          'ifc-lite-ifc-spaces-visible',
  spatialZones:    'ifc-lite-ifc-spatial-zones-visible',
  openings:        'ifc-lite-ifc-openings-visible',
  virtualElements: 'ifc-lite-ifc-virtual-elements-visible',
  site:            'ifc-lite-ifc-site-visible',
  ifcAnnotations:  'ifc-lite-ifc-annotations-visible',
  ifcGrid:         'ifc-lite-ifc-grid-visible',
  structuralGlyphs: 'ifc-lite-structural-glyphs-visible',
} as const;

/** Legacy alias — kept until external callers migrate. */
export const IFC_ANNOTATIONS_STORAGE_KEY = TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations;

function readPersistedBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return fallback;
  } catch (err) {
    // Blocked/unavailable storage (Safari private mode): fall back to default.
    console.warn(`[type-visibility] failed to read '${key}' from localStorage`, err);
    return fallback;
  }
}

// Semantic defaults applied when no localStorage preference is set.
// IfcSpace / IfcOpeningElement off — they cover walls and confuse novices
// on first load. IfcSite + IfcAnnotation + IfcGrid on — all three convey
// design intent users expect to see by default. (Issue #862 split grid
// into its own toggle so dense-grid models can hide grids without losing
// dimensions/labels.) Exported so the "Reset" action in the visibility
// menu can restore these without re-deriving them.
export const TYPE_VISIBILITY_SEMANTIC_DEFAULTS: TypeVisibility = {
  spaces: false,
  spatialZones: false,
  openings: false,
  // IfcVirtualElement off — non-physical clearance/boundary volumes that
  // obscure real geometry when present (issue #1133).
  virtualElements: false,
  site: true,
  ifcAnnotations: true,
  ifcGrid: true,
  structuralGlyphs: true,
};

/**
 * Resolve the full type-visibility preference set from localStorage.
 *
 * Read fresh on EVERY call — not captured once at module load. The store
 * applies this both at boot (slice init) and on every new-file load
 * (`resetViewerState`). A module-level constant would snapshot localStorage
 * at first import and then go stale after the first in-session toggle, so
 * loading a second model would silently revert the user's choices (e.g.
 * "Show Annotations" flipping back on). Reading live keeps every toggle
 * sticky across reloads AND across model swaps within a session.
 */
export function getPersistedTypeVisibility(): TypeVisibility {
  return {
    spaces:          readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.spaces, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.spaces),
    spatialZones:    readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.spatialZones, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.spatialZones),
    openings:        readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.openings, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.openings),
    virtualElements: readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.virtualElements, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.virtualElements),
    site:            readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.site, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.site),
    ifcAnnotations:  readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.ifcAnnotations),
    // Issue #862. Migration: if the new grid key isn't set yet, fall back to
    // the legacy combined `ifcAnnotations` preference so a user who turned
    // the old "Annotations & Grids" toggle off keeps grids hidden after
    // upgrade instead of grids silently reappearing (PR #868 review).
    ifcGrid:         readPersistedBool(
      TYPE_VISIBILITY_STORAGE_KEYS.ifcGrid,
      readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.ifcAnnotations, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.ifcGrid),
    ),
    structuralGlyphs: readPersistedBool(TYPE_VISIBILITY_STORAGE_KEYS.structuralGlyphs, TYPE_VISIBILITY_SEMANTIC_DEFAULTS.structuralGlyphs),
  };
}

/**
 * The 3D view mode for the Model/Types switch (#957 follow-up).
 *   'model' — show placed occurrences (the default; the building as designed).
 *   'types' — show the type-library shapes (each IfcTypeProduct's
 *             RepresentationMap at its MappingOrigin), hiding occurrences.
 * Orphan type geometry (a type with no occurrence, e.g. annex-E showcase files)
 * shows in BOTH modes since it is the only geometry the file has.
 */
export type TypeViewMode = 'model' | 'types';

export const TYPE_VIEW_MODE_STORAGE_KEY = 'ifc-lite-type-view-mode';
export const TYPE_VIEW_MODE_DEFAULT: TypeViewMode = 'model';

/** Resolve the persisted Model/Types view mode (read fresh, like type visibility). */
export function getPersistedTypeViewMode(): TypeViewMode {
  if (typeof window === 'undefined') return TYPE_VIEW_MODE_DEFAULT;
  try {
    return localStorage.getItem(TYPE_VIEW_MODE_STORAGE_KEY) === 'types' ? 'types' : 'model';
  } catch (err) {
    console.warn('[type-visibility] failed to read type view mode from localStorage', err);
    return TYPE_VIEW_MODE_DEFAULT;
  }
}
