/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Section plane state slice
 */

import type { StateCreator } from 'zustand';
import type { SectionPlane, SectionPlaneAxis, SectionCapStyle, SectionCapHatchId, CustomSectionPlane } from '../types.js';
import { SECTION_PLANE_DEFAULTS, SECTION_CAP_DEFAULTS } from '../constants.js';
import { planeBasis, nearestCardinalAxis } from '@ifc-lite/renderer/core';
import { facePickPlaneDistance } from './sectionFacePick.js';
import { createSectionBoxSlice, type SectionBoxSlice } from './sectionBoxSlice.js';
import { createSectionPlaneSetSlice, type SectionPlaneSetSlice } from './sectionPlaneSetSlice.js';
import { FIRST_SECTION_PLANE_NAME, newSectionPlaneId } from '@/lib/section/section-plane-set';

export { customPlaneCenter } from './section-plane-center';

// ─── Persistence ─────────────────────────────────────────────────────────
// Cap appearance (hatch pattern, colours, spacing, angle, whether the cap is
// shown at all) persists across reloads via localStorage, so the user's
// preferred cut surface survives closing and re-opening the app — it is
// pure display style, not tied to any model's geometry. See chatSlice.ts
// for the same direct-localStorage pattern used elsewhere in the store.
const CAP_STYLE_STORAGE_KEY     = 'ifc-lite:section-cap-style';
const CAP_SHOW_STORAGE_KEY      = 'ifc-lite:section-cap-show';
const OUTLINES_SHOW_STORAGE_KEY = 'ifc-lite:section-outlines-show';

const HATCH_IDS: readonly SectionCapHatchId[] = [
  'solid', 'diagonal', 'crossHatch', 'horizontal',
  'vertical', 'concrete', 'brick', 'insulation',
] as const;

function isHatchId(v: unknown): v is SectionCapHatchId {
  return typeof v === 'string' && (HATCH_IDS as readonly string[]).includes(v);
}

function isRgba(v: unknown): v is [number, number, number, number] {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function loadCapStyle(): SectionCapStyle {
  const fallback: SectionCapStyle = {
    fillColor:   [...SECTION_CAP_DEFAULTS.FILL_COLOR],
    strokeColor: [...SECTION_CAP_DEFAULTS.STROKE_COLOR],
    pattern:     SECTION_CAP_DEFAULTS.PATTERN,
    fillMode:    'uniform',
    spacingPx:   SECTION_CAP_DEFAULTS.SPACING_PX,
    angleRad:    SECTION_CAP_DEFAULTS.ANGLE_RAD,
    widthPx:     SECTION_CAP_DEFAULTS.WIDTH_PX,
    secondaryAngleRad: SECTION_CAP_DEFAULTS.SECONDARY_ANGLE_RAD,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(CAP_STYLE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      fillColor:   isRgba(parsed.fillColor)   ? parsed.fillColor   : fallback.fillColor,
      strokeColor: isRgba(parsed.strokeColor) ? parsed.strokeColor : fallback.strokeColor,
      pattern:     isHatchId(parsed.pattern)  ? parsed.pattern     : fallback.pattern,
      fillMode:    parsed.fillMode === 'element' ? 'element' : 'uniform',
      spacingPx:   typeof parsed.spacingPx === 'number' && Number.isFinite(parsed.spacingPx)
        ? Math.max(2, parsed.spacingPx) : fallback.spacingPx,
      angleRad:    typeof parsed.angleRad === 'number' && Number.isFinite(parsed.angleRad)
        ? parsed.angleRad : fallback.angleRad,
      widthPx:     typeof parsed.widthPx === 'number' && Number.isFinite(parsed.widthPx)
        ? Math.max(1, parsed.widthPx) : fallback.widthPx,
      secondaryAngleRad: typeof parsed.secondaryAngleRad === 'number' && Number.isFinite(parsed.secondaryAngleRad)
        ? parsed.secondaryAngleRad : fallback.secondaryAngleRad,
    };
  } catch (error) {
    console.warn('[section] failed to load cap style from localStorage', error);
    return fallback;
  }
}

function saveCapStyle(style: SectionCapStyle): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CAP_STYLE_STORAGE_KEY, JSON.stringify(style));
  } catch (error) {
    // Storage quota, private mode etc. — preference just doesn't persist this
    // session; log so a missing setting is at least diagnosable in devtools.
    console.warn('[section] failed to save cap style to localStorage', error);
  }
}

function loadBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch (error) {
    console.warn(`[section] failed to load preference '${key}' from localStorage`, error);
  }
  return fallback;
}

function saveBoolean(key: string, value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch (error) {
    console.warn(`[section] failed to save preference '${key}' to localStorage`, error);
  }
}

const loadShowCap      = () => loadBoolean(CAP_SHOW_STORAGE_KEY,      SECTION_PLANE_DEFAULTS.SHOW_CAP);
const saveShowCap      = (v: boolean) => saveBoolean(CAP_SHOW_STORAGE_KEY,      v);
const loadShowOutlines = () => loadBoolean(OUTLINES_SHOW_STORAGE_KEY, SECTION_PLANE_DEFAULTS.SHOW_OUTLINES);
const saveShowOutlines = (v: boolean) => saveBoolean(OUTLINES_SHOW_STORAGE_KEY, v);

/**
 * Live "where will I cut if you click here?" preview, set by the hover
 * dwell handler in `useMouseControls.ts` while `sectionPickMode` is on.
 *
 * `normal` is camera-oriented (matches the face-pick commit policy in
 * `selectionHandlers.ts`) so the preview's arrow points in the same
 * direction the actual cut will keep, and the user sees a visually
 * continuous transition on click. `point` is the world-space hit
 * location. `faceKey` is used by the hover handler to detect "still on
 * the same face" so cursor wobble within a flat surface doesn't
 * retrigger the dwell timer or repaint the overlay.
 */
export interface SectionPickPreview {
  normal:  [number, number, number];
  point:   [number, number, number];
  faceKey: string;
}

export interface SectionSlice extends SectionBoxSlice, SectionPlaneSetSlice {
  // State
  sectionPlane: SectionPlane;
  /**
   * When true, the next click on the canvas picks a face and sets the
   * section plane through it (world-space normal + point). Cleared after
   * one pick, a missed click, or a tool change. See
   * `selectionHandlers.ts` for the consumer.
   */
  sectionPickMode: boolean;
  /**
   * Hover preview for the face-pick gesture (issue #243 follow-up).
   * Populated by the dwell handler when the cursor pauses ~200ms over a
   * surface; consumed by `SectionVisualization.tsx` to paint a
   * translucent accent quad + a tiny normal arrow on the hovered face.
   * Cleared on cursor leaving the canvas, moving to a different face,
   * disarming pick mode, or successful commit.
   */
  sectionPickPreview: SectionPickPreview | null;

  // Actions
  setSectionPlaneAxis: (axis: SectionPlaneAxis) => void;
  setSectionPlanePosition: (position: number) => void;
  toggleSectionPlane: () => void;
  setSectionPlaneEnabled: (enabled: boolean) => void;
  flipSectionPlane: () => void;
  setSectionShowCap: (show: boolean) => void;
  setSectionShowOutlines: (show: boolean) => void;
  setSectionCapStyle: (style: Partial<SectionCapStyle>) => void;
  resetSectionPlane: () => void;
  /**
   * Set the section plane from a face pick. `normal` is the face's world-
   * space unit normal; `point` is any point on the face (typically the
   * raycast hit), oriented out of the visible surface. The plane is
   * `dot(worldPos, normal) = dot(point, normal) - inset` (#5480, `sectionFacePick.ts`).
   *
   * Resets `flipped` (relative to `normal`, as the renderer applies it) so every
   * face orientation keeps the cut side (#5644), and writes the nearest cardinal
   * `axis` + `position`; `cardinalSectionFlipped` maps the flip for readers of those.
   */
  setSectionPlaneFromFace: (
    normal: [number, number, number],
    point: [number, number, number],
    bounds?: { min: [number, number, number]; max: [number, number, number] },
  ) => void;
  /** Update only the custom plane's signed distance (drag gizmo / numeric input). */
  setSectionCustomDistance: (distance: number) => void;
  /** Arm/disarm the "next click picks a face" mode. Disarming clears any active hover preview. */
  setSectionPickMode: (enabled: boolean) => void;
  /**
   * Set or clear the live face-pick hover preview. `null` hides the
   * overlay (cursor left the canvas, moved to a new face, or the pick
   * mode was disarmed). Only the dwell-aware hover handler should set
   * this — it is purely a visual hint and does not change `sectionPlane`
   * (commit happens via `setSectionPlaneFromFace` on click).
   */
  setSectionPickPreview: (preview: SectionPickPreview | null) => void;
}

const getDefaultCapStyle = (): SectionCapStyle => loadCapStyle();

/**
 * Shared "is this face pick usable" predicate for both the commit
 * (`setSectionPlaneFromFace`) and hover (`setSectionPickPreview`) paths.
 * `MIN_PICK_NORMAL_LEN` is the magnitude floor for a degenerate triangle
 * normal; `Number.isFinite` is a separate question and both have to be asked
 * (#2495) — a floor alone answers "false" for `Infinity` and for `NaN` alike.
 */
const MIN_PICK_NORMAL_LEN = 1e-6;

function isDrawablePick(
  normal: readonly [number, number, number],
  point: readonly [number, number, number],
): boolean {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!Number.isFinite(len) || len < MIN_PICK_NORMAL_LEN) return false;
  return point.every(Number.isFinite);
}

export const getDefaultSectionPlane = (): SectionPlane => ({
  id: newSectionPlaneId(),
  name: '', // the placeholder is unnamed until a cut is made on it (isPristineSectionPlane)
  showGizmo: true,
  axis: SECTION_PLANE_DEFAULTS.AXIS,
  position: SECTION_PLANE_DEFAULTS.POSITION,
  enabled: SECTION_PLANE_DEFAULTS.ENABLED,
  flipped: SECTION_PLANE_DEFAULTS.FLIPPED,
  // showCap + showOutlines + capStyle come from localStorage so the
  // user's preferred cut-surface appearance survives reloads; the axis,
  // position, and enabled fields stay session-scoped because they only
  // make sense for the currently loaded model.
  showCap:      loadShowCap(),
  showOutlines: loadShowOutlines(),
  capStyle:     getDefaultCapStyle(),
});

export const createSectionSlice: StateCreator<SectionSlice, [], [], SectionSlice> = (set, get, api) => {
  // Every action below that creates/re-enables a cut goes through this one
  // path (#5893 review): `enabled` and `sceneState.section.visible` must
  // never diverge, or nothing renders with no feedback. `get()` is cast:
  // this slice types `set`/`get` narrowly (`sectionSlice.test.ts` stubs it
  // alone) — same as `uiSlice.ts`'s `setActiveTool` reaching `resetMeasureGesture`.
  const enableSectionPlane = (planePatch: Partial<SectionPlane> = {}): void => {
    set((state) => ({ sectionPlane: { ...state.sectionPlane, name: state.sectionPlane.name || FIRST_SECTION_PLANE_NAME, ...planePatch, enabled: true } }));
    (get() as unknown as { setSectionVisible?: (visible: boolean) => void }).setSectionVisible?.(true);
  };

  return {
  ...createSectionBoxSlice(set, get, api),
  ...createSectionPlaneSetSlice(set, get, api),
  // Initial state
  sectionPlane: getDefaultSectionPlane(),
  sectionPickMode: false,
  sectionPickPreview: null,

  // Actions
  setSectionPlaneAxis: (axis) => {
    // Picking an axis implicitly means "cut now": enable the clip and drop any
    // custom (face-picked) plane so the cardinal preset takes over cleanly.
    enableSectionPlane({ axis, custom: undefined, box: undefined });
  },

  setSectionPlanePosition: (position) => {
    const state = get();
    // Any finite percentage is a cut: past 0..100 it lies beyond the bounds
    // (a plan cut above the model top, #8162). Bounded inputs (the percent
    // control, SDK / embed commands) clamp before they get here. A non-finite
    // value is rejected and the current position kept: `Number(x) || 0`
    // alone would let `Infinity` through.
    const requested = Number(position);
    const current = state.sectionPlane.position;
    const nextPosition = Number.isFinite(requested) ? requested
      : Number.isFinite(current) ? current : SECTION_PLANE_DEFAULTS.POSITION;
    // Cardinal: percentage along the axis between bounds extents, persisted
    // (issue #243) for reopen. Custom: percentage along the picked normal
    // between the bounds-diagonal extents centred on `pickedAt` — not
    // persisted (model-relative). The renderer translates that to a signed
    // `distance`; the patch below stores the percentage and updates
    // `custom.distance` to match.
    const planePatch: Partial<SectionPlane> = { position: nextPosition };
    if (state.sectionPlane.custom) {
      const c = state.sectionPlane.custom;
      // Re-anchor from percentage: without renderer-supplied bounds here,
      // shift the existing distance by the percentage delta over a fixed
      // fallback span (10 world units per 100%; SectionPanel corrects it
      // with real bounds via `setSectionCustomDistance` once known).
      // `pickedAt` stays anchored; only `distance` changes.
      const fallbackSpan = 10;
      const dPct = Number.isFinite(current) ? (nextPosition - current) / 100 : 0;
      planePatch.custom = { ...c, distance: c.distance + dPct * fallbackSpan, alignment: undefined };
    }
    enableSectionPlane(planePatch);
  },

  toggleSectionPlane: () => {
    const enabling = !get().sectionPlane.enabled;
    if (enabling) { enableSectionPlane(); return; }
    set((state) => ({ sectionPlane: { ...state.sectionPlane, enabled: false } }));
  },

  // An explicit on/off also drops a parked cut (#4910); turning ON goes
  // through `enableSectionPlane` so a stale hidden toggle cannot survive it.
  setSectionPlaneEnabled: (enabled) => {
    if (enabled) { enableSectionPlane(); return; }
    set((state) => ({ sectionPlane: { ...state.sectionPlane, enabled: false, parked: false } }));
  },

  flipSectionPlane: () => set((state) => {
    // A plane is geometrically defined by `(normal, distance)`. Which
    // half-space is kept is a separate choice expressed by `flipped`.
    // The renderer's clip shader applies `flipped` independently
    // (`side = flipped ? -1 : 1`, then `distToPlane * side`), so toggling
    // the boolean alone is sufficient to swap the visible half-space —
    // for both cardinal and custom planes. Mutating `custom.normal` /
    // `custom.distance` here as well would double-cancel the shader's
    // own flip (negate-and-negate-again leaves the same half-space
    // clipped) and the flip button would have no visible effect.
    const flipped = !state.sectionPlane.flipped;
    return { sectionPlane: { ...state.sectionPlane, flipped } };
  }),

  setSectionShowCap: (showCap) => set((state) => {
    saveShowCap(showCap);
    // The cut-surface look is one user preference, not a per-plane setting (#7545): every plane carries it.
    return { sectionPlane: { ...state.sectionPlane, showCap }, inactiveSectionPlanes: state.inactiveSectionPlanes.map((p) => ({ ...p, showCap })) };
  }),

  setSectionShowOutlines: (showOutlines) => set((state) => {
    saveShowOutlines(showOutlines);
    return { sectionPlane: { ...state.sectionPlane, showOutlines }, inactiveSectionPlanes: state.inactiveSectionPlanes.map((p) => ({ ...p, showOutlines })) };
  }),

  setSectionCapStyle: (style) => set((state) => {
    const capStyle: SectionCapStyle = { ...state.sectionPlane.capStyle, ...style };
    saveCapStyle(capStyle);
    return { sectionPlane: { ...state.sectionPlane, capStyle }, inactiveSectionPlanes: state.inactiveSectionPlanes.map((p) => ({ ...p, capStyle })) };
  }),

  resetSectionPlane: () => set(() => {
    // Reset clears persisted cap style too — users asking for defaults expect
    // the defaults to stick on the next reload.
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(CAP_STYLE_STORAGE_KEY);
        window.localStorage.removeItem(CAP_SHOW_STORAGE_KEY);
        window.localStorage.removeItem(OUTLINES_SHOW_STORAGE_KEY);
      }
    } catch (error) {
      console.warn('[section] failed to clear persisted cap preferences', error);
    }
    return { sectionPlane: getDefaultSectionPlane(), inactiveSectionPlanes: [], sectionUndo: null, sectionPickMode: false, sectionPickPreview: null, sectionPickTarget: 'replace' as const };
  }),

  setSectionPlaneFromFace: (normal, point, bounds) => {
    const state = get();
    const nx = normal[0]; const ny = normal[1]; const nz = normal[2];
    const len = Math.hypot(nx, ny, nz);
    if (!isDrawablePick(normal, point)) {
      // Degenerate normal — disarm pick mode but don't poison the
      // renderer with NaNs. Also clear any in-flight hover preview so
      // the accent quad doesn't linger after a bogus pick attempt.
      // `point` is screened too: it only reached `distance` and
      // `pickedAt`, so a non-finite hit point produced a NaN plane
      // offset that the normal check never saw (#2495).
      console.warn('[section] face-pick received a degenerate normal or point; ignoring');
      set(() => ({ sectionPickMode: false, sectionPickPreview: null, sectionPickTarget: 'replace' as const }));
      return;
    }
    // An armed "add plane" pick makes room first (#7545); a degenerate pick above never does.
    if (state.sectionPickMode && state.sectionPickTarget === 'new' && !get().prepareNewSectionPlane()) {
      set(() => ({ sectionPickMode: false, sectionPickPreview: null, sectionPickTarget: 'replace' }));
      return;
    }
    const unit: [number, number, number] = [nx / len, ny / len, nz / len];
    const distance = facePickPlaneDistance(unit, point, bounds);
    const basis = planeBasis(unit);
    const cardinal = nearestCardinalAxis(unit);

    // Re-compute `position` along the chosen cardinal so legacy axis-aligned
    // consumers (drawings export, BCF) get a percentage that lines up with
    // the picked plane rather than whatever slider value was set before.
    // Without `bounds` we keep the previous value (P2 CR comment on PR
    // #581) — the SectionPanel passes bounds when available.
    let position = get().sectionPlane.position;
    if (bounds) {
      const axisIdx = cardinal.axis === 'side' ? 0 : cardinal.axis === 'down' ? 1 : 2;
      const axisMin = bounds.min[axisIdx];
      const axisMax = bounds.max[axisIdx];
      const range = axisMax - axisMin;
      if (range > 1e-6) {
        const along = point[axisIdx];
        position = Math.min(100, Math.max(0,
          ((along - axisMin) / range) * 100,
        ));
      }
    }

    const custom: CustomSectionPlane = {
      normal:    unit,
      distance,
      datum:     distance,
      pickedAt:  [point[0], point[1], point[2]],
      tangent:   basis.tangent,
      bitangent: basis.bitangent,
    };

    set(() => ({
      sectionPickMode: false,
      sectionPickTarget: 'replace' as const,
      // Commit consumes the preview — the accent quad transitions
      // visually into the actual cap on the next render. Clearing here
      // (rather than waiting for the hover handler) avoids a frame of
      // double-render where both preview and cap paint the same face.
      sectionPickPreview: null,
    }));
    enableSectionPlane({ axis: cardinal.axis, flipped: false, position, custom, box: undefined });
  },

  setSectionCustomDistance: (distance) => set((state) => {
    if (!state.sectionPlane.custom || !Number.isFinite(distance)) {
      return state;
    }
    return {
      sectionPlane: {
        ...state.sectionPlane,
        custom: { ...state.sectionPlane.custom, distance, alignment: undefined },
      },
    };
  }),

  setSectionPickMode: (enabled) => set((state) => (
    // Disarming pick mode also drops any hovering preview overlay so
    // it doesn't linger after the user toggles off (Esc, second toggle
    // press, tool change). Re-arming starts fresh.
    enabled
      ? { sectionPickMode: true, sectionPickTarget: 'replace' as const, ...(state.sectionPlane.custom?.alignment ? {
        sectionPlane: { ...state.sectionPlane, custom: { ...state.sectionPlane.custom, alignment: undefined } },
      } : {}) }
      : { sectionPickMode: false, sectionPickPreview: null, sectionPickTarget: 'replace' as const }
  )),

  setSectionPickPreview: (preview) => set((state) => {
    // Setting a preview while pick mode is OFF would put the accent
    // quad on screen with no way to commit it — guard against that so
    // a stale hover event firing after disarm doesn't reintroduce the
    // overlay.
    if (preview !== null && !state.sectionPickMode) {
      return state;
    }
    // Screen the geometry the same way the COMMIT path
    // (`setSectionPlaneFromFace` above) already screens it. The hover
    // path had no such gate, so it was the one route by which a raw
    // picked normal reached a basis derivation (#2495). `len < 1e-6`
    // alone would not do: `Infinity < 1e-6` is false and `NaN < 1e-6`
    // is false, so both sail through a magnitude floor and only
    // `Number.isFinite` rejects them.
    if (preview !== null && !isDrawablePick(preview.normal, preview.point)) {
      return state.sectionPickPreview === null ? state : { sectionPickPreview: null };
    }
    return { sectionPickPreview: preview };
  }),
  };
};
