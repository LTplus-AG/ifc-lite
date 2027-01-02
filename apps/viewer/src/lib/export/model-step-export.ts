/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { viewerDrawingAnnotations } from '@/lib/export/viewer-drawing-annotations';
import { countStepEntities, type SectionExportOptions, type StepExportOptions } from '@ifc-lite/export';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { prepareAppearanceSerialization } from '../appearance/serialization.js';
import { hasScheduleChangesForModel, spliceScheduleIntoExport, type ExportResultLike, type ExportScheduleState } from '@/sdk/adapters/export-schedule-splice';

import { hostedWarnings } from '@/lib/collab/room-hosted';
import { omittedPropertiesWarning } from '@/lib/collab/room-step-export.js';
import { roomPlacementWarnings, roomQuantityWarnings, roomAttributeWarnings } from './room-warnings';
import { englishWarning } from './shown-warning';
import { statsAfterSectionCut } from './section-warnings.js';
import { stepExportSource } from './step-records.js';

// Re-exported so ExportDialog reaches it through an import it already has.
export { exportFailureMessage } from './step-records.js';

/** One edited STEP source for downloads and cloud uploads (#6587).
 * Visibility ids belong to the viewer model; portable room sources remap them.
 * Return image resources alongside STEP so no transport silently loses them.
 * Rejects with `StepRecordsUnavailableError` when the store has no STEP records.
 */
export async function exportModelStep(input: {
  modelId: string;
  section?: SectionExportOptions;
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  options: StepExportOptions;
  scheduleState: ExportScheduleState | null;
}) {
  const { StepExporter, exportRefusalError, exportWarnings } = await import('@/lib/export/step-export-runtime');
  const { modelId, options } = input;
  const schedule = options.applyMutations === false ? null : input.scheduleState;
  const portable = stepExportSource(input.dataStore, input.mutationView, modelId);
  const dataStore = portable?.dataStore ?? input.dataStore;
  const view = portable ? portable.mutationView : input.mutationView;
  const spliceSchedule = schedule !== null && hasScheduleChangesForModel(modelId, schedule, dataStore, view);
  const serialized = prepareAppearanceSerialization(modelId, dataStore, options.applyMutations !== false ? view : undefined);
  const toSourceId = (id: number) => portable ? portable.toSourceIds(new Set([id]))?.values().next().value : id;
  const effectiveView = options.applyMutations === false
    ? serialized.view
    : viewerDrawingAnnotations(modelId, dataStore, serialized.view, toSourceId);
  const preserveSource = options.preserveSource && !spliceSchedule && !input.section ? options.preserveSource : false;
  const result = await new StepExporter(dataStore, effectiveView).exportAsync({
    ...options,
    preserveSource,
    hiddenEntityIds: portable ? portable.toSourceIds(options.hiddenEntityIds) ?? undefined : options.hiddenEntityIds,
    isolatedEntityIds: portable ? portable.toSourceIds(options.isolatedEntityIds) : options.isolatedEntityIds,
    onWarnings: options.onWarnings ?? (() => {}),
  }).catch((error: unknown) => { throw exportRefusalError(error); });
  // Crop first: its visible-only closure keeps only what products and relationships
  // reference, so a schedule spliced earlier would lose its unattached tasks.
  let exported: ExportResultLike = { content: result.content };
  let stats = result.stats;
  if (input.section) {
    const bytes = typeof result.content === 'string' ? new TextEncoder().encode(result.content) : result.content;
    const { exportSectionedStep } = await import('@ifc-lite/export');
    const cropped = await exportSectionedStep(bytes, input.section);
    exported = cropped;
    // Before the schedule: its new records can take the ids of removed ones.
    stats = statsAfterSectionCut(stats, bytes, cropped.content);
  }
  const spliced = spliceSchedule
    ? spliceScheduleIntoExport(exported, modelId, dataStore, schedule, options.schema, view)
    : exported;
  const missing = options.applyMutations === false ? undefined : portable;
  const hosted = options.applyMutations === false ? [] : hostedWarnings(input.dataStore);
  const room = missing ? [
    ...roomPlacementWarnings(missing),
    ...omittedPropertiesWarning(missing.omittedProperties),
    ...roomQuantityWarnings(missing),
    ...roomAttributeWarnings(missing),
  ] : [];
  const shownWarnings = [...exportWarnings(stats), ...hosted, ...room];
  stats = { ...stats, warnings: [...stats.warnings, ...hosted, ...room.map(englishWarning)] };
  return {
    content: spliced.content,
    scheduleRefused: spliced.scheduleRefused,
    stats: input.section ? { ...stats, entityCount: countStepEntities(typeof spliced.content === 'string' ? new TextEncoder().encode(spliced.content) : spliced.content) } : stats,
    /** `stats.warnings` for the user, in the viewer's language where it has a text (#14777). */
    shownWarnings,
    resources: serialized.resources,
  };
}
