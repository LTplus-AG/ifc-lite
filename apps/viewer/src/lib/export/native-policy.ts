/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { hasRetainedGeometryModel, hasRetainedShapeOnlyModel, RETAINED_EXACT_ONLY_REASON, RETAINED_SHAPE_ONLY_REASON } from '@/store/retainedGeometry';
import { hasUnboundedStreamingModel, UNBOUNDED_READ_ONLY_REASON } from '@/store/unboundedStreaming';
import { resolve as t } from '@/i18n/registry';
import type { ExportCommandId } from '@/components/viewer/toolbar/export-commands';
import type { ViewerState } from '@/store';
export const MESH_DERIVED_EXPORTS: ReadonlySet<string> = new Set(['glb', 'kmz', 'ion', 'usd', '3dm']);
export const EXACT_ONLY_EXPORTS: ReadonlySet<string> = new Set(['usd', '3dm', 'energy', 'ion']);
// View captures use the displayed frame. JSON and the two IFCX entry
// points can write effective rows, including creations with no source layers.
// CSV also needs STEP, but reads just the active model.
export const STEP_MODEL_EXPORTS: ReadonlySet<ExportCommandId> = new Set([
  'anonymized', 'usd', '3dm', 'cityjson', 'energy',
]);
const requiresLayers: ReadonlySet<ExportCommandId> = new Set(['glb', 'kmz', 'ion', 'landxml-terrain']);
export function needsEnabledLayers(command: ExportCommandId): boolean {
  return requiresLayers.has(command);
}
/** Same toolbar launch gate, returning a human-readable refusal for automation callers. */
export function nativeExportBlockReason(format: string, state: ViewerState): string | null {
  if (format !== 'screenshot' && hasUnboundedStreamingModel(state.models)) return t(UNBOUNDED_READ_ONLY_REASON);
  if (MESH_DERIVED_EXPORTS.has(format) && hasRetainedShapeOnlyModel(state.models)) return t(RETAINED_SHAPE_ONLY_REASON);
  if (EXACT_ONLY_EXPORTS.has(format) && hasRetainedGeometryModel(state.models)) return t(RETAINED_EXACT_ONLY_REASON);
  return null;
}
