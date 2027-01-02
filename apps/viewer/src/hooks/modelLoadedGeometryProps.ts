/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryDiagnostics, SkippedHungElements, StallPhase, StallPhaseHandle, TessellationQuality } from '@ifc-lite/geometry';
import { resolve } from '@/i18n/registry';
import { LENGTH_ON_LINE } from '@/lib/loadReport';

/**
 * Read the phase a #4902 `stallPhaseHandle` reports, if any. Extracted as its
 * own function (rather than inlined at the `geometry_processing`
 * `captureException` call in `useIfcLoader.ts`) so its behaviour — not just
 * its presence near that call — is unit-testable directly: `undefined` before
 * the pool has wired a reader in, `undefined` when no handle was passed at
 * all, and the pool's own reported phase once one exists.
 */
export function geometryProcessingStallPhase(handle: StallPhaseHandle | undefined): StallPhase | undefined {
  return handle?.getStallPhase?.();
}

/**
 * Geometry-attribution properties for the `ifc_model_loaded` event (issue #2388).
 *
 * #2388 observed the SAME file on the SAME build reporting two different
 * `total_triangles` with an identical `mesh_count`, i.e. the extra triangles are
 * distributed *within* existing meshes. `total_triangles` alone cannot say which
 * of the geometry pipeline's environment-conditional inputs moved, because none
 * of them rode the event:
 *
 *  - `totalCsgFailures` reached the main thread on the streaming `complete`
 *    event but was only `console.info`'d (`useIfcLoader`, added in #1439) — it
 *    was never captured, so no historical load can be attributed at all.
 *  - `skipSmallCuts` (viewer `geometryMode`) and the load-time tessellation tier
 *    (`resolveLoadTessellationTier`, plus the persisted `?geomTier=` override and
 *    the resource-retry downgrade to `lowest`) BOTH change per-element triangle
 *    counts while leaving the mesh roster untouched — the exact signature of
 *    #2388 — and BOTH are resolved from `localStorage`, so two browsers on one
 *    build legitimately mesh the same file differently. Neither records a CSG
 *    failure: the small-cut skip returns the un-cut host with no `record_failure`
 *    call at all (`rust/geometry/src/processors/boolean/mod.rs`), so a load that
 *    differs only by these reports `total_csg_failures: 0`.
 *
 * Absent diagnostics stay ABSENT rather than being flattened to `0`. A fabricated
 * zero would read as "CSG ruled out" on a load where the counter never arrived,
 * which is precisely the mis-attribution this field exists to prevent.
 */
export interface ModelLoadedGeometryPropsInputs {
  /** `diagnostics` from the geometry stream's `complete` event, if any producer emitted it. */
  diagnostics: GeometryDiagnostics | null | undefined;
  /** Elements skipped because their geometry call hung (#4884); absent when none were. */
  skippedHungElements?: SkippedHungElements;
  /** The tier handed to the GeometryProcessor; `undefined`/`null` = engine default (medium). */
  tessellationTier: TessellationQuality | null | undefined;
  /** The small-cut skip the load actually ran with (viewer `geometryMode === 'fast'`). */
  skipSmallCuts: boolean;
  /**
   * True when this load is the automatic retry that a resource-limit failure
   * started (`resolveResourceRetryTier` -> `loadFile({ isResourceRetry: true })`).
   *
   * The tier ALONE cannot say this. `resolveResourceRetryTier` always returns
   * `'lowest'` when it retries (`lib/resource-retry.ts`), and a FIRST attempt
   * independently resolves to `'lowest'` for any `fast`-mode file at or above
   * `AUTO_LOWEST_TIER_MB = 150` or under a pinned `?geomTier=lowest`
   * (`store/geometryFidelity.ts:187-196`) — so `tessellation_tier: 'lowest'`
   * describes a degraded reload and a normal large-file load identically. The
   * flag is threaded from the load's own options rather than inferred from the
   * tier, because inferring it would re-create exactly that ambiguity.
   */
  isResourceRetry: boolean;
}

/** PostHog property bag; `undefined` values are dropped by posthog-js. */
export function buildModelLoadedGeometryProps(
  inputs: ModelLoadedGeometryPropsInputs,
): Record<string, string | number | boolean | undefined> {
  const d = inputs.diagnostics ?? undefined;
  return {
    total_csg_failures: d?.totalCsgFailures,
    csg_products_with_failures: d?.productsWithFailures,
    csg_silent_no_ops: d?.silentNoOps,
    // `failuresByReason` is sorted desc by count by the producer/merger, so [0]
    // is the dominant reason. Omitted when nothing failed.
    csg_top_failure_reason: d?.failuresByReason?.[0]?.reason,
    // #4884: which models still carry an element whose geometry never finishes,
    // and of what IFC type (schema keywords only, never ids or names). Absent,
    // not 0, when nothing was skipped, like the CSG counts above.
    hung_elements_skipped: inputs.skippedHungElements?.expressIds.length,
    hung_element_types: inputs.skippedHungElements?.byType.map((t) => `${t.ifcType}:${t.count}`).join(','),
    // `undefined` from `resolveLoadTessellationTier` IS the engine default —
    // report it by name so it is distinguishable from a build that sent nothing.
    tessellation_tier: inputs.tessellationTier ?? 'medium',
    skip_small_cuts: inputs.skipSmallCuts,
    // `false` MUST survive to the wire: it is the statement "this load was a
    // normal first attempt", which is what separates a degraded reload from a
    // large-file load that resolved to the same tier on its own.
    is_resource_retry: inputs.isResourceRetry,
  };
}

/**
 * Surface the main-thread console summary for a streaming `complete` event's
 * geometry diagnostics: CSG failures / silent no-ops as info, and dropped
 * representation items (unsupported type or failed geometry, so the affected
 * elements are missing or incomplete) as a warning. Each half is independently
 * guarded, so a load with only one kind of trouble reports only that one.
 *
 * One entry point rather than one per surface, so the caller in `useIfcLoader`
 * does not have to know how many surfaces there are: adding a third is a change
 * here, not in the hook whose module-size budget put these functions in this
 * file in the first place. `fileName` disambiguates the primary model from a
 * federated add.
 */
export function warnGeometryDiagnostics(
  fileName: string,
  diagnostics: GeometryDiagnostics,
): void {
  if (diagnostics.totalCsgFailures > 0 || diagnostics.silentNoOps > 0) {
    console.info(
      `[useIfc] ${fileName} geometry diagnostics: ${diagnostics.totalCsgFailures} CSG failure(s) ` +
        `across ${diagnostics.productsWithFailures} product(s), ${diagnostics.silentNoOps} silent no-op(s)`,
      diagnostics,
    );
  }
  // Sixteen of each kind: work limits, and solids drawn shorter.
  const isShorter = ({ budget }: { budget: string }) => budget === LENGTH_ON_LINE;
  const listed = diagnostics.budgetRefusals ?? [];
  const refusals = [listed.filter((r) => !isShorter(r)), listed.filter(isShorter)].flatMap((kind) => kind.slice(0, 16));
  for (const refusal of refusals) {
    console.warn(`[useIfc] ${fileName}: ` + (isShorter(refusal)
      ? `drawn shorter than in the file: ${refusal.budget} drawn=${refusal.limit} authored=${refusal.reached} `
      : `work budget refusal: ${refusal.budget} limit=${refusal.limit} reached=${refusal.reached} `) + `product=#${refusal.productId ?? 'unknown'} ` +
      `${refusal.productType ?? 'unknown'} GlobalId=${refusal.GlobalId ?? 'unavailable'} source=#${refusal.sourceId}`);
  }
  const moreRefusals = (diagnostics.totalBudgetRefusals ?? listed.length) - refusals.length;
  if (moreRefusals > 0) {
    console.warn(`[useIfc] ${fileName}: and ${moreRefusals} more not listed (work budget refusals or solids drawn shorter than in the file)`);
  }
  if ((diagnostics.totalUnsupportedItems ?? 0) > 0) {
    console.warn(
      `[useIfc] ${fileName}: ${diagnostics.totalUnsupportedItems} representation item(s) dropped ` +
        `(unsupported type or failed geometry) — these elements are missing or incomplete`,
      diagnostics.unsupportedItemsByType,
    );
  }
}

/**
 * Tell the user that some elements are missing because their geometry never
 * finished (#4884). The load itself completed: before recovery existed, one such
 * element failed the whole model with "Geometry stream stalled". Express ids go
 * to the console only, where the user can look them up in their own model.
 */
export function reportSkippedHungElements(
  fileName: string,
  skipped: SkippedHungElements,
  notify: (message: string) => void,
): void {
  const count = skipped.expressIds.length;
  console.warn(
    `[useIfc] ${fileName}: ${count} element(s) skipped because their geometry never finished ` +
      `(#${skipped.expressIds.join(', #')})`,
    skipped.byType,
  );
  notify(
    `"${fileName}" loaded without ${count} element${count === 1 ? '' : 's'} whose geometry could not be computed ` +
      `(${skipped.byType.map((t) => t.ifcType).join(', ')}).`,
  );
}

/**
 * Tell the user that some type geometry is missing because the type records
 * that carry it could not be decoded (F2, #8341). `count` comes from the
 * geometry stream's `complete` event; an absent (unknown) or zero count says
 * nothing. Only type-library geometry is affected, so the message says no more.
 */
export function reportOmittedTypeRecords(
  fileName: string,
  count: number | undefined,
  notify: (message: string) => void,
): void {
  if (count === undefined || count <= 0) return;
  notify(resolve('loadReportPanel.omittedTypeRecords', { name: fileName, count }));
}

/**
 * The WASM event distinguishes a partial refusal. A server can identify the
 * unreadable project or the record holding an unusable conversion factor.
 */
export function reportRefusedLengthUnit(
  fileName: string,
  notify: (message: string) => void,
  cause?: 'project' | 'factor' | 'partial',
): void {
  const params = { name: fileName };
  const message = cause === 'partial' ? resolve('loadReportPanel.partialLength', params)
    : cause === 'project' ? resolve('loadReportPanel.unreadableLength', params)
    : cause === 'factor' ? resolve('loadReportPanel.invalidLengthFactor', params)
    : resolve('loadReportPanel.refusedLength', params);
  console.warn('[useIfc]', message);
  notify(message);
}
