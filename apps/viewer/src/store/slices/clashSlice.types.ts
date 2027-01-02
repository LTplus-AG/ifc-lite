/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public types of the clash slice: the `ClashSlice` state/action contract and the
 * small aliases it is written in. `clashSlice.ts` re-exports the ones importers use.
 */

import type {
  ClashResult,
  ClashGroup,
  ClashMode,
  ClashProgress,
  ClashReview,
  ClashReviewStatus,
  ClashReviewDisposition,
  ClashSortBy,
} from '@ifc-lite/clash';
import type { ClashExclusionRule } from '@/lib/clash/exclusions';
import type { ClashSolidDegenerateReason } from '@/lib/clash/intersection-solid';
import type { ClashVisibilityOwnership } from '@/lib/clash/visibility-ownership';
import type {
  ClashPreset,
  ClashGlobalSettings,
  ClashSettingsGroupBy,
  SaveResult,
} from '@/lib/clash/persistence';
import type { PrecomputedClashProjection } from './clash-result-projection';
import type { HostClashRules } from '@/lib/clash/host-rules';

/**
 * Why the focused clash has no intersection solid to show. Extends the wasm
 * kernel's own `ClashSolidDegenerateReason` with one JS-only case: the
 * on-demand compute itself threw (an unexpected error, not a kernel verdict)
 * — kept distinct from the kernel's reasons so a UI string never claims the
 * kernel ruled on a pair it never actually got a verdict from.
 */
export type ClashSolidUnavailableReason = ClashSolidDegenerateReason | 'compute-error';

/** How the rest of the model is shown when a clash is focused (#1275). Lives
 *  here (not in `useClash`) so the panel's view choice persists across panel
 *  switches. (#1464) */
export const CLASH_FOCUS_MODES = ['highlight', 'isolate', 'ghost'] as const;
export type ClashFocusMode = (typeof CLASH_FOCUS_MODES)[number];

export type ClashGroupBy = ClashSettingsGroupBy;
export type { ClashPreset, ClashGlobalSettings, SaveResult };
export type { ClashExclusionRule };

/** Fields a user supplies when adding a custom rule (id/flags filled in here).
 *  Derived from `ClashPreset` so an optional side filter (#3902), or any later
 *  addition, reaches `createClashPreset` without a second list to keep in step. */
export type NewClashPreset = Omit<ClashPreset, 'id' | 'enabled' | 'builtin' | 'description'> & {
  description?: string;
};

export interface ClashSlice {
  clashPanelVisible: boolean;
  /**
   * The last run's output with the user's ENABLED exclusions removed — what the
   * panel, the grouping and the BCF export all read.
   */
  clashResult: ClashResult | null;
  /**
   * The same run, unfiltered. Kept so toggling or removing an exclusion can
   * re-derive `clashResult` (and `clashGroups`) instead of re-running detection,
   * which is what makes an exclusion genuinely undoable.
   */
  clashRawResult: ClashResult | null;
  clashGroups: ClashGroup[] | null;
  /**
   * Provenance of `clashGroups` — which of the two writers produced it.
   * `'derived'`: computed from `clashRawResult` by `deriveGroups` (spatial
   * clusters, via `setClashResult`, `setClashClusterEpsilon`, or an exclusion
   * edit). `'manual'`: an explicit override (`setClashGroups`, the duplicate
   * scan's coincident-SET grouping). `null` iff `clashGroups` is `null`.
   *
   * This is the gate that keeps the two writers from fighting over the same
   * field: `deriveGroups` refuses to replace a `'manual'` grouping unless it
   * is also given a genuinely new raw result (a fresh run always wins — see
   * `deriveGroups`'s `newRun` parameter). Without this, a later
   * `setClashClusterEpsilon` or exclusion edit — neither of which runs a new
   * scan — would silently re-derive spatial clusters over the SAME duplicate
   * pairs a manual grouping already covers, mislabeling instead of leaving it
   * alone (found in review of #2535, PR comment 5305847983).
   */
  clashGroupsKind: 'derived' | 'manual' | null;
  clashRunning: boolean;
  clashError: string | null; /** See lib/clash/clash-error-kind.ts. */ clashErrorKind: 'unavailable' | 'unknown-target' | 'refused' | 'stale' | 'parse-failed' | 'internal' | null;
  /**
   * Monotonic count of COMPLETED detection runs (all-clashes, matrix, preset,
   * duplicate scan). Bumped by `useClash` right after each successful
   * `setClashResult` - never on error paths and never reset - so a consumer
   * needing "a run completed since X" (e.g. the clash tour's run gate) can
   * baseline-compare a number instead of reference-diffing `clashResult`.
   */
  clashRunSeq: number;
  /** Live detection progress for the running rule (null when idle). */
  clashProgress: ClashProgress | null;
  /** Detection settings (persisted). */
  clashMode: ClashMode;
  clashTolerance: number;
  clashClearance: number;
  /** Duplicate-scan position tolerance (m) — feeds `findDuplicates`; distinct
   *  from `clashTolerance`, the clash engine's touching band (#2530). */
  clashDuplicateTolerance: number;
  clashClusterEpsilon: number;
  clashReportTouch: boolean;
  /** How the result list is organized (persisted). */
  clashGroupBy: ClashGroupBy;
  clashSettingsSaveRefused: boolean;
  /** Result-list sort key - view state, kept in the store so it survives a
   *  panel switch instead of resetting to default each time. (#1464) */
  clashSortBy: ClashSortBy;
  /** "Hide touching" result filter - view state, same persistence. (#1464) */
  clashHideTouching: boolean;
  /** On-select focus presentation (highlight / isolate / ghost). (#1464) */
  clashFocusMode: ClashFocusMode;
  /** The clash panel's open folded section ('detection' | 'quality' | 'filters'
   *  | 'excluded'), or null. In the store so a tour step can open the section
   *  that holds its anchor. */
  clashOpenSection: string | null;
  /** "List only": everything between the panel header and the result list folds
   *  into one line. A per-user preference, persisted (`CLASH_LIST_ONLY_KEY`). */
  clashListOnly: boolean;
  /** Last explicit choice in this session, independent of storage and temporary tour changes. */
  clashListOnlyChoice: { value: boolean; revision: number } | null;
  /** Built-in + custom rule presets (persisted). */
  clashPresets: ClashPreset[];
  /**
   * Rules the host's configuration defines (`ViewerRuntimeConfig.clash`, e.g. a round's
   * matrix), with the user's selection in `enabled`. For this page only, never persisted.
   */
  clashHostRules: HostClashRules | null;
  /**
   * Per-clash REVIEW state (status + optional comment), keyed by the durable
   * `clashReviewKey` from `@ifc-lite/clash` so it survives reloads, re-runs and
   * revisions. Persisted separately from the run result (workspace state, like
   * presets); never wiped by `clearClash`. (#1468)
   */
  clashReviews: Map<string, ClashReview>;
  clashReviewsSaveRefused: boolean;
  /** Which review statuses are shown in the panel list (view filter). (#1468) */
  clashStatusFilter: Set<ClashReviewStatus>;
  /**
   * The user's own exclusion rules — "this overlap is by design" (persisted).
   * A whole IFC type pair or one specific element pair; see
   * `lib/clash/exclusions.ts`. Distinct from a REVIEW, which annotates a clash
   * without hiding it, and from the engine's IFC-derived exclusions, which the
   * user never sees.
   */
  clashExclusions: ClashExclusionRule[];
  /** Rule id → how many clashes of `clashRawResult` that rule covers (disabled ones too). */
  clashExclusionCounts: Map<string, number>;
  /** How many clashes the enabled rules are currently hiding. */
  clashSuppressedCount: number;
  /** Currently focused clash id (for highlight in the list). */
  clashSelectedId: string | null;
  /**
   * Per-element highlight tint for the focused clash pair — `Map<globalId, RGBA>`
   * (element A one vibrant colour, element B another). Fed to the renderer so the
   * selection glow paints A and B distinctly instead of the single selection
   * blue. `null` when no clash is focused. (#1277/#1339)
   */
  clashHighlightColors: Map<number, [number, number, number, number]> | null;
  /**
   * World-space AABB of the focused clash's overlap region (`Clash.bounds`),
   * drawn as a distinct-colour wireframe box so the overlap reads as a third
   * colour next to the two glowing elements. `null` when no clash is focused.
   * (#1277)
   */
  clashOverlapBox: { min: [number, number, number]; max: [number, number, number] } | null;
  /**
   * The focused clash's CONTACT geometry as a flat world-frame line-list (the
   * real shared-face polygon outlines / intersection lines). Preferred over the
   * AABB `clashOverlapBox` when present. `null` when no clash is focused or the
   * contact could not be computed (then the box is used). (#1402) Drawn in `clashOverlap` (#5490).
   */
  clashContactLines: { vertices: number[] } | null;
  /**
   * Whether the focused clash's region box is drawn in the 3D view. On by
   * default (#1402): with the tight contact bounds (#1362 Bug B) the box marks
   * the actual penetration region instead of the old whole-element AABB that
   * obscured everything. It draws on the always-visible overlay so it shows
   * through the (often isolated) clashing solids; toggle it off in clash settings.
   */
  showClashRegionBox: boolean;

  /**
   * Whether the focused clash's TRUE intersection volume (BIMcollab Zoom /
   * Solibri style opaque solid) is available for the 3D view:
   * - `none`: no clash focused.
   * - `computing`: `focusClash` kicked off the on-demand wasm compute; the
   *   existing contact marker (box/lines) is shown meanwhile so the user
   *   never sees "nothing" while it resolves.
   * - `solid`: the kernel resolved a solid — `clashSolidMesh` is populated
   *   and both parents are drawn see-through so it reads inside them.
   * - `unavailable`: the kernel could not resolve a solid (see
   *   `clashSolidReason` / `clashSolidThicknessM` / `clashSolidRequiredM`) —
   *   the existing contact marker stays the presentation, with a UI label
   *   explaining why so "no solid" doesn't read as "no clash".
   */
  clashSolidStatus: 'none' | 'computing' | 'solid' | 'unavailable';
  /** World-space intersection mesh, f64 positions. `null` unless `clashSolidStatus === 'solid'`. */
  clashSolidMesh: { positions: Float64Array; indices: Uint32Array } | null;
  /** Enclosed volume of the solid, m³. `0` unless `clashSolidStatus === 'solid'`. */
  clashSolidVolumeM3: number;
  /** Why no solid, when `clashSolidStatus === 'unavailable'`. `null` otherwise. */
  clashSolidReason: ClashSolidUnavailableReason | null;
  /** For `below-kernel-resolution`: measured thinnest extent, metres. `0` otherwise. */
  clashSolidThicknessM: number;
  /** For `below-kernel-resolution`: depth the kernel would have needed, metres. `0` otherwise. */
  clashSolidRequiredM: number;
  /**
   * The clashing pair to draw see-through while the solid shows, so the overlap
   * volume inside them stays visible in every focus mode. Null when there is no
   * solid.
   */
  clashSolidSeeThrough: ReadonlySet<number> | null;
  /**
   * Monotonic counter bumped by every store action that can invalidate an
   * in-flight `focusClash` solid compute: `setClashSelectedId` (the focused
   * clash changed or was cleared) and `clearClashSolid` / `clearClash` (the
   * presentation was torn down without a selection change, e.g. `selectElement`).
   * The async compute in `useClash.focusClash` captures this value right after
   * kicking off, and only writes its result if it is still current when the
   * promise settles — this makes the guard store state instead of a private
   * `useRef`, so ANY teardown path that resets the focused-clash presentation
   * invalidates the compute by construction, not just the ones that remembered
   * to call a specific cancel function (#2574 review: `tours/clash.ts` and
   * `store/homeView.ts` reset these same fields directly and neither could
   * reach a hook-private ref guard).
   */
  clashSolidRequestSeq: number;
  /**
   * Which SHARED visibility channel (`isolatedEntities` / `ghostExceptEntities`,
   * visibilitySlice) the clash presentation currently owns, and the exact
   * content it installed there. `null` when clash owns neither — including
   * after a `highlight`-mode focus, which clears both channels and takes
   * ownership of neither.
   *
   * Written by `useClash`'s two install helpers, read by
   * `releaseOwnedClashVisibility` (`lib/clash/visibility-ownership.ts`), which
   * is the single release both the hook's run-start discard and every
   * model-lifecycle teardown go through.
   *
   * It lives HERE, not in a `useRef` inside `useClash`, because the store-level
   * teardowns (`removeModel`, `clearAllModels`, `resetViewerState`) cannot read
   * a hook-private ref and were left inferring ownership from
   * `clashSelectedId` — a SELECTION fact, wrong in both directions (#2654 third
   * review; see the module doc on `visibility-ownership.ts`). Same shape as the
   * lens slice's `lensRuleIsolation` / `lensAppliedHiddenIds`, which record
   * lens ownership of these same channels in the store for the same reason.
   *
   * PART of `CLASH_FOCUS_RESET` (#2654 fourth review): ending a focus ends the
   * claim, so the by-hand "clear both channels" teardowns drop it without each
   * having to remember to. That is only safe because every caller releases
   * BEFORE it clears the focus — see the ordering note on `CLASH_FOCUS_RESET`.
   * The visibility CHANNELS stay out of that constant: `clearClashFocus()` also
   * runs at RUN START, where the release must stay ownership-aware (#2662 P2).
   */
  clashVisibilityOwned: ClashVisibilityOwnership;

  setClashPanelVisible: (visible: boolean) => void;
  toggleClashPanel: () => void;
  setClashResult: (result: ClashResult | null, precomputed?: PrecomputedClashProjection) => void;
  /**
   * Overrides the derived spatial-cluster grouping with an explicit one, and
   * marks it `'manual'` in `clashGroupsKind`. Used only by the duplicate scan
   * (#2530): `setClashResult` just derived `clashGroups` as spatial clusters
   * over the AABB-overlap pairs, which isn't the grouping duplicate results
   * should show — the scan replaces it with coincident SETS right after.
   *
   * CORRECTION (review of #2535, PR comment 5305847983): a previous version of
   * this doc claimed a later `setClashClusterEpsilon` or exclusion change
   * "still re-derives spatial clusters from `clashRawResult`... (acceptable:
   * neither applies to a duplicate-scan result)". That was false — the
   * duplicate scan's `setClashResult(res)` call (before this one) makes
   * `clashRawResult` the duplicate scan's OWN pairwise result, so both DO
   * apply to it. The override now survives them because `deriveGroups`
   * refuses to replace a `'manual'` grouping without a genuinely new raw
   * result: it lasts exactly until the next `setClashResult` (a real run),
   * not merely until the next re-derivation from the same raw result.
   */
  setClashGroups: (groups: ClashGroup[] | null) => void;
  bumpClashRunSeq: () => void;
  setClashRunning: (running: boolean) => void;
  setClashError: (...args: [error: null] | [error: string, kind: NonNullable<ClashSlice['clashErrorKind']>]) => void;
  setClashProgress: (progress: ClashProgress | null) => void;
  setClashMode: (mode: ClashMode) => void;
  setClashTolerance: (tolerance: number) => void;
  setClashClearance: (clearance: number) => void;
  setClashDuplicateTolerance: (tolerance: number) => void;
  setClashClusterEpsilon: (epsilon: number) => void;
  setClashReportTouch: (reportTouch: boolean) => void;
  setClashGroupBy: (groupBy: ClashGroupBy) => void;
  setClashSortBy: (sortBy: ClashSortBy) => void;
  setClashHideTouching: (hide: boolean) => void;
  setClashFocusMode: (mode: ClashFocusMode) => void;
  setClashOpenSection: (section: string | null) => void;
  /** Saves the choice unless `persist` is false (a tour revealing folded controls). */
  setClashListOnly: (listOnly: boolean, options?: { persist?: boolean }) => void;
  resetClashSettings: () => void;
  setClashSelectedId: (id: string | null) => void;
  setClashHighlightColors: (colors: Map<number, [number, number, number, number]> | null) => void;
  setClashOverlapBox: (box: { min: [number, number, number]; max: [number, number, number] } | null) => void;
  setClashContactLines: (lines: { vertices: number[] } | null) => void;
  setShowClashRegionBox: (show: boolean) => void;
  /** `focusClash` kicked off the on-demand solid compute for the pair now focused. */
  setClashSolidComputing: () => void;
  /** The compute resolved a solid. */
  setClashSolid: (mesh: { positions: Float64Array; indices: Uint32Array }, volumeM3: number, seeThrough?: ReadonlySet<number> | null) => void;
  /** The compute resolved a degenerate result — no solid to show. */
  setClashSolidUnavailable: (reason: ClashSolidUnavailableReason, thicknessM: number, requiredM: number) => void;
  /** Back to `'none'` — no clash focused. */
  clearClashSolid: () => void;
  /** Record (or drop) clash's claim on a shared visibility channel. Called by
   *  `useClash`'s install helpers and by `releaseOwnedClashVisibility`; nothing
   *  else should write it. */
  setClashVisibilityOwned: (owned: ClashVisibilityOwnership) => void;
  /**
   * End the focused-clash PRESENTATION entirely: the A/B pair tint, the contact
   * marker (lines + AABB box) and the intersection solid, plus the selected id
   * and the `clashSolidRequestSeq` bump that invalidates an in-flight compute.
   *
   * This is the ONLY complete spelling of "stop drawing the focused clash", and
   * every teardown path must call it rather than listing fields by hand. The
   * field list lived inline in seven callers and each one had drifted to a
   * different subset — `removeModel` cleared the solid but not the contact
   * marker, `ClashPanel`'s unmount cleared the box but not the lines — because
   * `Viewport.tsx` draws the marker from an effect keyed ONLY on
   * `clashContactLines`/`clashOverlapBox`, which reads neither `clashSelectedId`
   * nor `clashSolidStatus`. Dropping the solid therefore does NOT retract the
   * wireframe, and it hung in world space over models that were already gone
   * (#2654 review).
   *
   * Does NOT touch the clash RESULT (that is `clearClash`), nor the
   * ghost/isolation/colour-override channels, which are owned by other slices
   * and restored per-caller (an active lens must come back, not be blanked).
   */
  clearClashFocus: () => void;
  // Preset CRUD (persisted). Every one of these returns a SaveResult and only
  // commits to the store when the write actually landed, so the panel can never
  // show a rule change as applied that a refused write (quota, or storage
  // blocked entirely) would undo on the next reload. Callers surface the
  // failure via `result.message`.
  createClashPreset: (input: NewClashPreset) => SaveResult;
  /** Set once at start from the configuration. */
  setClashHostRules: (rules: HostClashRules | null) => void;
  /** Select or deselect one host rule for the next "Run project rules". */
  setClashHostRuleEnabled: (id: string, enabled: boolean) => void;
  updateClashPreset: (id: string, patch: Partial<Omit<ClashPreset, 'id' | 'builtin'>>) => SaveResult;
  /** No-op (and `{ ok: true }`) for a built-in or unknown id: nothing to persist. */
  deleteClashPreset: (id: string) => SaveResult;
  setClashPresetEnabled: (id: string, enabled: boolean) => SaveResult;
  resetClashPresets: () => SaveResult;
  importClashPresets: (presets: ClashPreset[]) => SaveResult;
  /** Merge a patch into a clash's review (status and/or comment) and persist.
   *  Resetting to the default (open, empty comment) drops the entry. (#1468) */
  /** `disposition` (accepted only): `'ignored'` records an ignored clash; `null` clears it; omitted keeps it unless the status changes. */
  setClashReview: (key: string, patch: { status?: ClashReviewStatus; comment?: string; disposition?: ClashReviewDisposition | null }) => SaveResult;
  /** Toggle whether a review status is shown in the list. */
  toggleClashStatusFilter: (status: ClashReviewStatus) => void;
  // Exclusion CRUD (persisted). Gated on the write landing, like preset CRUD:
  // an exclusion the panel shows as saved but storage refused would silently
  // come back on the next reload.
  /** Add a rule. A duplicate (same kind + same pair, either order) is a no-op. */
  addClashExclusion: (rule: ClashExclusionRule) => SaveResult;
  removeClashExclusion: (id: string) => SaveResult;
  setClashExclusionEnabled: (id: string, enabled: boolean) => SaveResult;
  clearClashExclusions: () => SaveResult;
  /**
   * Replace the entire clash config (presets + detection settings) and persist.
   * Used when activating a flavor/profile so each one carries its own rule-set.
   *
   * All-or-nothing: the two writes go to two independent localStorage keys, so
   * a refused write (quota, or storage blocked entirely) is undone and nothing
   * is committed to the store. Callers report `result.message`.
   */
  applyClashFlavorConfig: (config: { presets: ClashPreset[]; settings: ClashGlobalSettings }) => SaveResult;
  clearClash: () => void;
}
