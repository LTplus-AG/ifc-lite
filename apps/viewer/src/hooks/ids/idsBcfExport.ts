/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS -> BCF export pipeline: entity bounds collection, optional per-topic
 * snapshot capture, BCF project assembly, and the file write/download. Pulled
 * out of `useIDS`'s `exportReportBCF` callback — the logic reads/writes the
 * viewer store and renderer directly, so it isn't a "pure" function, but it
 * has exactly one entry point and no other caller, which is what makes it a
 * coherent module on its own rather than 230 lines inline in the hook.
 */

import { trackExportCompleted } from '@/lib/analytics';
import type { ValidationReport } from '@ifc-lite/ids';
import type { EntityBoundsInput, IDSBCFExportOptions } from '@ifc-lite/bcf';
import { createBCFFromIDSReport, writeBCF } from '@ifc-lite/bcf';
import type { GeometryResult } from '@ifc-lite/geometry';
import { bcfExportFilename, downloadBlob } from '@/lib/export/download';
import { IDS_BCF_MAX_TOPICS } from '@/lib/ids/bcf-topic-estimate';
import { collectIdsBcfEntityBounds } from './idsBcfBounds';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { bcfWorldOffset, projectViewpointsToWorld } from '@/hooks/bcf/viewpoint-world-frame';
import type { FederatedModel } from '@/store';
import { resolveEntityRef, useViewerStore } from '@/store';
import { assertDrawnModelsCurrent, drawnModels } from '@/lib/geometry-backing/drawn-models';
import { storedShapeOutOfPlace } from '@/lib/geometry-backing/stored-flat-evidence';
import { createPlacedEntityBoundsLookup } from '@/lib/model-placement/selection-bounds';
import { combineEntityBounds } from '@/lib/visibility/visible-bounds';
import { completeIdsBcfViewpoints } from './idsBcfViewpoints';
import { featureRefusal } from '@/lib/feature-refusals';
import type { IDSBCFExportSettings, IDSExportProgress } from '@/components/viewer/IDSExportDialog';

export interface RunIdsBcfExportParams {
  /** Host-owned artifact sink; browser callers retain the native download default. */
  emit?: (blob: Blob, filename: string) => void | Promise<void>;
  signal?: AbortSignal;
  /** Honor the supplied snapshot setting for every grouping when called by an operation. */
  explicitSnapshots?: boolean;
  report: ValidationReport;
  settings: IDSBCFExportSettings;
  models: Map<string, FederatedModel>;
  /** The legacy single-model geometry result, read via a ref in the caller. */
  legacyGeometryResult: GeometryResult | null;
  toViewerGlobalId: (modelId: string, expressId: number) => number | undefined;
  bcfAuthor: string | undefined;
  setBcfExportProgress: (progress: IDSExportProgress | null) => void;
  setBcfProject: (project: ReturnType<typeof createBCFFromIDSReport>) => void;
  setBcfPanelVisible: (visible: boolean) => void;
}

/** Throws from the first time a model of the report is found changed, also when it is back in place afterwards. */
function reportedModelsWatch(report: ValidationReport): () => void {
  const state = useViewerStore.getState();
  const reported = new Set(report.specificationResults.flatMap((spec) => spec.entityResults.map((entity) => entity.modelId)));
  // A report of a single model can name it "default".
  const drawn = drawnModels(state, state.models.size === 1 ? state.models.keys() : reported);
  let refusal: unknown;
  return () => {
    if (refusal) throw refusal;
    try {
      assertDrawnModelsCurrent(drawn, useViewerStore.getState());
    } catch (error) {
      refusal = error;
      throw error;
    }
  };
}

/**
 * Runs the full IDS-report-to-BCF export: collects entity bounds, optionally
 * builds the BCF project, captures a snapshot per exported topic, writes it,
 * downloads it, and optionally loads it into the
 * BCF panel. Throws on failure — the caller is responsible for catching and
 * surfacing the error (and for resetting export progress on catch).
 */
export async function runIdsBcfExport({
  report,
  settings,
  models,
  legacyGeometryResult,
  toViewerGlobalId,
  bcfAuthor,
  setBcfExportProgress,
  setBcfProject,
  setBcfPanelVisible,
  emit,
  signal,
  explicitSnapshots = false,
}: RunIdsBcfExportParams): Promise<void> {
  signal?.throwIfAborted();
  const {
    topicGrouping,
    includePassingEntities,
    includeCamera,
    includeSnapshots,
    loadIntoBcfPanel,
  } = settings;
  // The panel offers automatic capture for grouped topics, whose snapshot
  // switch is hidden. Native callers can explicitly opt out of that capture.
  const captureGroupedSnapshots = (!explicitSnapshots || includeSnapshots) && getGlobalRenderer() !== null;
  const snapshots = topicGrouping === 'per-specification'
    ? (captureGroupedSnapshots ? 'best-effort' : 'off')
    : includeSnapshots ? 'required' : 'off';

  // Phase 1: Collect entity bounds (needed for both camera and snapshots)
  let entityBounds: Map<string, EntityBoundsInput> | undefined;
  // Every camera is built from these bounds, before the first picture. A model that moves while the pictures are
  // taken would be shown where it was, so the export is refused, as a GLB or a view PDF is (#14845).
  let assertInPlace: (() => void) | undefined;

  if (includeCamera || snapshots !== 'off') {
    setBcfExportProgress({ phase: 'building', current: 0, total: 1, message: featureRefusal('bcfExport.bounds') });

    assertInPlace = reportedModelsWatch(report);
    const scene = getGlobalRenderer()?.getScene();
    const storedBounds = createPlacedEntityBoundsLookup(null); // elements of a model reopened from its stored copy (#14770)
    entityBounds = collectIdsBcfEntityBounds(
      report, includePassingEntities, models, legacyGeometryResult, toViewerGlobalId,
      (id) => scene?.getEntityBoundingBox(id) ?? combineEntityBounds(storedBounds(id), scene?.getInstancedEntityBounds(id)),
      useViewerStore.getState().cameraCallbacks.resolveHighlightIds,
      (id) => storedShapeOutOfPlace(useViewerStore.getState(), resolveEntityRef(id).modelId, id),
    );
  }

  // Phase 2: Build the capped project before spending GPU work on snapshots
  setBcfExportProgress({ phase: 'writing', current: 0, total: 1, message: featureRefusal('bcfExport.project') });

  // Rule-set reports (#5138, PR 3 onward) have no `IDSDocument` to read a
  // title/author from.
  const document = report.source.kind === 'ids' ? report.source.document : null;

  // NOT implemented in this PR (plan §6: "one topic per failed SetResult…
  // if ≤60 lines, else say so"): `SetResult.members` is `{modelId,
  // expressId}[]`, with no IFC GlobalId to hand `createTopic`'s
  // `components: [{ ifcGuid }]` directly (`packages/bcf/src/
  // ids-reporter.ts:719-778`) — every existing entity-result topic gets its
  // `ifcGuid` from `EntityResult.globalId`, which `SetResult` has no
  // equivalent of. Resolving one would need either a GlobalId lookup
  // threaded into the published `@ifc-lite/bcf` package's report input, or
  // pre-resolving every member's GlobalId in this file before calling
  // `createBCFFromIDSReport` and widening `IDSReportInput`/
  // `buildTopicsPerEntity`'s sibling to accept `setResults` — both are a
  // real package API change (versioning, a changeset, its own tests), not a
  // ≤60-line addition here. Per-entity topics (including a rule set's
  // `duplicate` member rows, which land in `entityResults` too) already
  // export correctly; only the SET-level summary topic is missing.

  const exportOptions: IDSBCFExportOptions = {
    author: bcfAuthor || document?.info.author || 'ids-validator@ifc-lite',
    projectName: `IDS Report${report.targetScope ? ` (filtered, ${report.targetScope.entityCount} candidates)` : ''} - ${document?.info.title ?? 'Untitled'}`,
    topicGrouping,
    includePassingEntities,
    maxTopics: IDS_BCF_MAX_TOPICS,
    entityBounds,
    aspectRatio: getGlobalRenderer()?.getCamera().getAspect(),
  };

  const bcfProject = createBCFFromIDSReport(
    {
      title: document?.info.title ?? 'Validation Report',
      description: document?.info.description,
      specificationResults: report.specificationResults,
    },
    exportOptions,
  );
  if (report.targetScope) {
    const note = `Filtered population: ${report.targetScope.entityCount} candidates. This is not a whole-model validation.`;
    for (const topic of bcfProject.topics.values()) topic.description = [note, topic.description].filter(Boolean).join('\n\n');
  }
  await completeIdsBcfViewpoints(
    bcfProject, report, entityBounds, getGlobalRenderer(), toViewerGlobalId,
    useViewerStore.getState().cameraCallbacks.resolveHighlightIds,
    { includeCamera, snapshots }, setBcfExportProgress, signal, assertInPlace,
  );
  // Entity bounds (and so the framing cameras) are in the render frame; BCF is world (#4806).
  projectViewpointsToWorld(bcfProject, bcfWorldOffset(models, legacyGeometryResult));

  signal?.throwIfAborted();
  // Phase 4: Write BCF and download
  setBcfExportProgress({ phase: 'writing', current: 1, total: 2, message: featureRefusal('bcfExport.file') });

  const blob = await writeBCF(bcfProject);
  signal?.throwIfAborted();
  const filename = bcfExportFilename(`ids-report-${new Date().toISOString().split('T')[0]}`);
  if (emit) await emit(blob, filename);
  else {
    downloadBlob(blob, filename);
    trackExportCompleted({ format: 'bcfzip', surface: 'ids_panel' });
  }

  // Phase 5: Load into BCF panel if requested
  if (loadIntoBcfPanel) {
    setBcfProject(bcfProject);
    setBcfPanelVisible(true);
  }

  // The caller owns clearing this after a delay: it knows whether a newer
  // export has started since.
  setBcfExportProgress({ phase: 'done', current: 1, total: 1, message: featureRefusal('bcfExport.done') });
}
