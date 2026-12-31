/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `loadFile` branch for a site-context GLB (`@ifc-lite/site-context`):
 * decode it, build one category's model, and hand it to the one
 * `finalizeModel` every format goes through, with the document's spatial
 * reference so federation places it against the anchor model.
 *
 * Both ways in arrive here: a GLB the viewer fetched (one category per file)
 * and one the CLI wrote and the user dropped (every category in one file).
 * The second is split: the first category with geometry loads as this load's
 * model, every other one is dispatched as its own federated load of a
 * single-category GLB, so the two end in the same models.
 *
 * Legacy heights: site context is in LN02 (EPSG:5728). An anchor that states another
 * vertical datum is refused here, before anything is built; one that states
 * none is placed under the shared-height assumption
 * (`siteContextVerticalPolicy`), which the model record and the card report.
 * Revision 2 retains its own frame and requires declared compatible heights.
 */

import { resolve as translate } from '@/i18n/registry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult, ModelSpatialReference } from '@ifc-lite/geometry';
import { SiteContextFormatError, type SiteContextLayer } from '@ifc-lite/site-context';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { useViewerStore } from '@/store';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { toast } from '@/components/ui/toast';
import { captureModelLoaded, snapshotFromGeometry } from '../../utils/loadTelemetry.js';
import { LOAD_COMPLETE } from '../modelLoadCanceller.js';
import { sourceArrayBuffer } from './sourceBuffers.js';
import { removeFederatedModel } from './federationRemove.js';
import { siteContextHeightRefusal } from './ifcGeorefAssumptions.js';
import { applyInitialHiddenState } from './initialHiddenState.js';
import { siteContextViewerModel, siteContextModelName, terrainPlanBox } from '@/lib/site-context/site-context-model';
import { parcelDisplayWidth } from '@/lib/site-context/parcel-outline';
import { siteContextFileName } from '@/lib/site-context/site-context-glb';
import { reserveContextSnapshot, reserveTemporaryContextDecode, type ContextSnapshotLease } from '@/lib/site-context/context-budget-session';
import {
  FOOTPRINT_PREVIEW_UNPLACED,
  OVERTURE_BUILDINGS_EMPTY,
  OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
  readViewerContext,
  encodeViewerCategory,
  inspectFootprintGroundState,
  snapshotAdmissionRefusal,
  type ViewerContextDocument,
} from '@/lib/site-context/site-context-snapshot';
import { markWorldwideSubject } from '@/lib/site-context/worldwide-context-subject';
import { siteContextPlacementReference } from '@/lib/site-context/site-context-anchor';
import { adoptSiteContextModel } from '@/lib/site-context/site-context-arrival';
import type { SiteContextArrival } from '../modelLoadOptions.js';
import type { ViewerModelPayload } from './viewerModelIngest.js';
import { fileOpeningText, loadPhase } from '@/lib/file-opening-text';

export interface SiteContextLoadOptions {
  buffer: ArrayBuffer | SharedArrayBuffer;
  /** Already validated by an authoritative shared-format decoder. */
  document?: ViewerContextDocument;
  /** Parsed City/descriptor bytes are not the model's stored category GLB. */
  encodeCategorySource?: boolean;
  onSourcePrepared?(file: File, bytes: Uint8Array): void;
  modelId: string;
  /** The file's name: a model still called by it is renamed to its category, as a fetched one is. */
  fileName: string;
  fileSizeMB: number;
  targetKind: 'primary' | 'federated';
  totalStartTime: number;
  wasHidden: boolean;
  trace: LoadTrace;
  isStale(): boolean;
  setProgress(progress: { phase: string; percent: number }): void;
  settleLoadUi(progress?: { phase: string; percent: number } | null): void;
  onPrimary(result: ViewerModelPayload): void;
  finalize(
    dataStore: IfcDataStore,
    geometry: GeometryResult,
    schemaVersion: 'IFC4',
    patch: { loadPath: 'site-context'; spatialReference: ModelSpatialReference },
  ): Promise<void>;
  /** Start a federated load of another category's single-category GLB. */
  loadSibling(file: File, name: string): void;
  /** The fetch run this load belongs to; absent for a dropped site-context GLB. */
  arrival?: SiteContextArrival;
  /** Called when a panel-triggered empty footprint preview is handled inline without publishing a model. */
  onHandledEmpty?(): void;
  onError(code: string, message: string): void;
}

/**
 * The building the core marked as the model's own (`subject`), as the record
 * the card shows: its express ids in this model, name and how it was matched.
 */
export function subjectOf(layer: SiteContextLayer): SiteContextModelInfo['hiddenSubject'] | null {
  // Every feature marked subject: the tiles can split one building (one EGID) into several objects.
  const indices = layer.features.flatMap((feature, index) => (feature.subject === true ? [index] : []));
  if (indices.length === 0) return null;
  // Named after the building, also when the source lists one of its parts first.
  const marked = indices.map((index) => layer.features[index]);
  const ids = new Set(marked.flatMap((f) => ('sourceObjectId' in f ? [f.sourceObjectId] : [])));
  const isPart = (f: SiteContextLayer['features'][number]) =>
    'parentSourceObjectIds' in f && Array.isArray(f.parentSourceObjectIds) && f.parentSourceObjectIds.some((id) => ids.has(id));
  const feature = marked.find((f) => !isPart(f)) ?? marked[0];
  const match = feature.provenance.subjectMatch;
  const method = match && typeof match === 'object' && !Array.isArray(match) && typeof match.method === 'string' ? match.method : 'unknown';
  const overlap = match && typeof match === 'object' && !Array.isArray(match) && typeof match.overlap === 'number' ? match.overlap : undefined;
  const unnamed = 'sourceObjectId' in feature && feature.sourceObjectId === feature.name;
  return { expressIds: indices.map((index) => index + 1), name: feature.name, ...(unnamed ? { unnamed } : {}), method, ...(overlap !== undefined ? { overlap } : {}) };
}

const hasGeometry = (layer: SiteContextLayer): boolean =>
  layer.features.some((feature) => feature.mesh !== null && feature.mesh.indices.length > 0);

/** What is missing comes before remarks on single objects, so that a shortened list still names every gap. */
function gapsFirst(issues: SiteContextLayer['issues'], reasons: readonly string[]): SiteContextLayer['issues'] {
  const isGap = (issue: SiteContextLayer['issues'][number]) => reasons.includes(issue.message);
  return [...issues.filter(isGap), ...issues.filter(issue => !isGap(issue))];
}

/** Why a category cannot load as a model, in the user's words. */
function emptyCategoryMessage(layer: SiteContextLayer): string {
  if (layer.kind === 'buildings') {
    const ground = inspectFootprintGroundState(layer);
    if ((ground.status === 'ground-unavailable' || ground.status === 'empty') && ground.groundIssue) {
      return ground.groundIssue.message;
    }
  }
  const reasons = layer.issues.map((issue) => issue.message).join('; ');
  const category = translate(`siteContext.category.${layer.kind}`);
  return reasons
    ? translate('notices.siteContext.emptyBecause', { category, reason: reasons })
    : translate('notices.siteContext.empty', { category });
}

/**
 * Hand a valid panel-triggered footprint preview with expected zero geometry
 * (empty Overture area, underground-only Overture area, or 0/N placed in
 * source-heights mode) back to the panel for inline reporting instead of
 * raising a global model-load error. Strictly excludes ground-unavailable,
 * unknown empty layers, corruption/format failures, and dropped standalone files.
 */
function tryHandleEmptyFootprintPreview(
  layer: SiteContextLayer,
  onEmpty: NonNullable<SiteContextArrival['onEmptyFootprintPreview']>,
): boolean {
  if (layer.kind !== 'buildings') return false;
  const ground = inspectFootprintGroundState(layer);
  if (
    ground.status === 'empty'
    && (ground.groundIssue?.code === OVERTURE_BUILDINGS_EMPTY
      || ground.groundIssue?.code === OVERTURE_BUILDINGS_UNDERGROUND_ONLY)
  ) {
    const undergroundOnly = ground.groundIssue.code === OVERTURE_BUILDINGS_UNDERGROUND_ONLY;
    return onEmpty({
      kind: 'buildings',
      reason: undergroundOnly ? 'underground-only' : 'no-buildings',
      unplacedCount: 0,
      totalCount: 0,
      ...(undergroundOnly && typeof ground.groundIssue.count === 'number'
        ? { undergroundCount: ground.groundIssue.count }
        : {}),
      message: ground.groundIssue.message,
      issues: layer.issues,
      attribution: layer.attribution,
    });
  }
  if (
    ground.status !== 'partial-unplaced'
    || ground.placedCount !== 0
    || ground.unplacedCount <= 0
    || ground.totalCount <= 0
    || ground.groundIssue?.code !== FOOTPRINT_PREVIEW_UNPLACED
  ) {
    return false;
  }
  return onEmpty({
    kind: 'buildings',
    reason: 'source-heights',
    unplacedCount: ground.unplacedCount,
    totalCount: ground.totalCount,
    message: ground.groundIssue.message,
    issues: layer.issues,
    attribution: layer.attribution,
  });
}

/** The anchor's declared heights, if they are not LN02, as the refusal the user reads. */
export function siteContextAnchorRefusal(anchor: ModelSpatialReference | null | undefined): string | null {
  const declared = anchor ? siteContextHeightRefusal(anchor) : null;
  if (!declared) return null;
  return `Site context heights are LN02 (EPSG:5728); the anchor model declares ${declared}. `
    + 'The two height systems are not mixed, so the site context was not loaded. '
    + 'If the model is really in LN02, correct its vertical datum in the georeference editor.';
}

/** Split `doc` into the category this load takes and the ones dispatched as siblings. */
export function planSiteContextLoad(doc: ViewerContextDocument): {
  here: SiteContextLayer | null;
  siblings: SiteContextLayer[];
  empty: SiteContextLayer[];
} {
  const withGeometry = doc.layers.filter(hasGeometry);
  return {
    here: withGeometry[0] ?? null,
    siblings: withGeometry.slice(1),
    empty: doc.layers.filter((layer) => !hasGeometry(layer)),
  };
}

const halfExtent = (box: readonly [number, number, number, number]): number => Math.max(box[2] - box[0], box[3] - box[1]) / 2;

/**
 * The site radius the parcel line is drawn for: this file's own terrain box,
 * else the running request's radius, else a loaded context terrain (a dropped
 * file's parcel arrives as a sibling after its terrain), else 300 m.
 */
export function siteRadiusFor(doc: ViewerContextDocument): number {
  const terrain = doc.layers.find((layer) => layer.kind === 'terrain');
  const own = terrain ? terrainPlanBox(terrain) : null;
  if (own) return halfExtent(own);
  const state = useViewerStore.getState();
  if (state.siteContextRequest) return state.siteContextRequest.radius;
  for (const record of state.siteContextModels.values()) if (record.planBox) return halfExtent(record.planBox);
  return 300;
}

export async function loadSiteContextModel(options: SiteContextLoadOptions): Promise<void> {
  const { isStale, setProgress, settleLoadUi } = options;
  const started = performance.now();
  setProgress({ ...loadPhase('siteContext'), percent: 10 });
  let lease: ContextSnapshotLease | undefined;
  let siblingDecodeLease: { release(): void } | undefined;
  let adopted = false;
  try {
    const source = sourceArrayBuffer(options.buffer, 'source.arrayBuffer');
    const doc = options.document ?? await readViewerContext(new Uint8Array(source));
    if (isStale()) return;
    const anchor = siteContextPlacementReference() ?? (doc.snapshot
      ? [...useViewerStore.getState().models.values()].find((model) => model.id !== options.modelId && model.spatialReference?.horizontal)?.spatialReference
      : undefined);
    const refusal = doc.snapshot ? snapshotAdmissionRefusal(doc.snapshot, anchor) : siteContextAnchorRefusal(anchor);
    if (refusal) {
      options.onError(doc.snapshot ? 'snapshot-admission' : 'height-datum-mismatch', refusal);
      settleLoadUi();
      return;
    }
    const plan = planSiteContextLoad(doc);
    if (
      !plan.here
      && plan.empty.length === 1
      && options.arrival?.onEmptyFootprintPreview
      && tryHandleEmptyFootprintPreview(plan.empty[0], options.arrival.onEmptyFootprintPreview)
    ) {
      options.onHandledEmpty?.();
      settleLoadUi();
      return;
    }
    for (const layer of plan.empty) toast.info(emptyCategoryMessage(layer));
    if (!plan.here) {
      options.onError('no-geometry', plan.empty.map(emptyCategoryMessage).join(' ') || fileOpeningText('siteContext.noCategories'));
      settleLoadUi();
      return;
    }
    const coverage = doc.snapshot?.layers.find((layer) => layer === plan.here)?.coverage;
    if (!plan.here.complete && options.arrival?.onIncompleteLayer?.(gapsFirst(plan.here.issues, coverage?.reasons ?? []))) {
      options.onHandledEmpty?.();
      settleLoadUi();
      return;
    }
    if (!anchor && useViewerStore.getState().models.size > (options.targetKind === 'federated' ? 0 : 1)) {
      toast.info(translate('notices.siteContext.ownFrame'));
    }
    if (doc.snapshot && options.arrival?.wholeCategory && plan.here.kind === 'buildings') {
      await markWorldwideSubject(doc.snapshot, plan.here, options.arrival.anchorModelId);
      if (isStale()) return;
    }
    // A file holding one category keeps its own bytes as the store's source; a
    // split file gives each model the single-category GLB it was loaded from.
    const own = doc.layers.length === 1 && !options.encodeCategorySource ? source : (await encodeViewerCategory(doc, plan.here)).slice().buffer;
    if (isStale()) return;
    const categoryFile = new File([own], siteContextFileName(plan.here.kind), { type: 'model/gltf-binary' });
    options.onSourcePrepared?.(categoryFile, new Uint8Array(own));
    // The shared budget is sized for worldwide snapshots. One Swiss 500 m building layer
    // alone exceeds it, so Swiss documents keep only their radius and per-layer triangle limits (#14395).
    if (doc.snapshot) {
      if (plan.siblings.length > 0) siblingDecodeLease = reserveTemporaryContextDecode(plan.siblings);
      lease = reserveContextSnapshot(options.modelId, { layers: [plan.here] }, own.byteLength);
    }
    const payload = siteContextViewerModel(
      doc,
      plan.here,
      own,
      performance.now() - started,
      {
        parcelWidth: parcelDisplayWidth(siteRadiusFor(doc)),
        style: useViewerStore.getState().siteContextVisualStyle,
      },
      doc.snapshot,
    );
    if (isStale()) return;
    lease?.adopt(payload.geometryResult);
    if (options.targetKind === 'primary') options.onPrimary(payload);
    setProgress({ ...loadPhase('placingSiteContext'), percent: 80 });
    await options.finalize(payload.dataStore, payload.geometryResult, 'IFC4', {
      loadPath: 'site-context', spatialReference: payload.spatialReference,
    });
    if (isStale()) return;
    const state = useViewerStore.getState();
    const alignment = state.models.get(options.modelId)?.federationAlignmentStatus;
    if (options.arrival?.wholeCategory && alignment !== 'same-crs' && alignment !== 'reprojected' && alignment !== 'identity') {
      removeFederatedModel(options.modelId);
      options.onError('site-context-placement', 'Could not place this source in the project’s coordinate frame.');
      settleLoadUi();
      return;
    }
    adopted = true;
    state.updateModel(options.modelId, { sourceFile: categoryFile, fileSize: own.byteLength });
    if (state.models.get(options.modelId)?.name === options.fileName) state.updateModel(options.modelId, { name: siteContextModelName(plan.here.kind) });
    const record = state.models.get(options.modelId);
    const heightAssumed = record?.ifcSharedVerticalDatumAssumed === true;
    const planBox = !doc.snapshot && plan.here.kind === 'terrain' ? terrainPlanBox(plan.here) : null;
    const subject = plan.here.kind === 'buildings' ? subjectOf(plan.here) : null;
    const replacement = terrainReplacementOf(plan.here);
    // Read here: marking the project's own building above can add an issue.
    const issues = gapsFirst(plan.here.issues, coverage?.reasons ?? []);
    state.registerSiteContextModel(options.modelId, {
      kind: plan.here.kind,
      attribution: plan.here.attribution,
      issues,
      complete: plan.here.complete,
      origin: doc.origin,
      ...(doc.snapshot?.frame.crs && doc.snapshot.frame.verticalCrs && replacement
        && doc.snapshot.sources.some(source => source.id === replacement.sourceId)
        ? { terrainReplacement: replacement } : {}),
      ...(doc.snapshot && coverage
        ? { snapshot: { frame: doc.snapshot.frame, sources: doc.snapshot.sources, coverage } } : { legacySwiss: true }),
      ...(planBox ? { planBox } : {}),
      ...(heightAssumed ? { heightAssumed } : {}),
      ...(subject ? { hiddenSubject: subject } : {}),
      ...(options.arrival?.worldwideAnchor ? { worldwideAnchor: options.arrival.worldwideAnchor } : {}),
      ...(options.arrival?.anchorModelId ? { anchorModelId: options.arrival.anchorModelId } : {}),
      ...(options.arrival?.fetchedArea ? { fetchedArea: options.arrival.fetchedArea } : {}),
    });
    // The model's own building, as swissBUILDINGS3D has it, would stand where
    // the model stands: it starts hidden through the ordinary per-entity hide
    // state, so the tree and the card can show it again.
    if (subject) applyInitialHiddenState(options.modelId, subject.expressIds);
    // One site context per scene, on every path: this model replaces the loaded one of its kind.
    await adoptSiteContextModel(options.modelId, { ...plan.here, issues }, options.arrival);
    if (heightAssumed && !doc.snapshot) {
      toast.info(translate('notices.siteContext.heightAssumed'));
    }
    if (record?.federationAlignmentStatus === 'failed') {
      toast.error(translate('notices.siteContext.notPlaced'));
    }
    for (const layer of plan.siblings) {
      if (isStale()) return;
      const bytes = await encodeViewerCategory(doc, layer);
      if (isStale()) return;
      options.loadSibling(new File([bytes.slice().buffer], siteContextFileName(layer.kind)), siteContextModelName(layer.kind));
    }
    captureModelLoaded({
      format: 'site-context', file_size_mb: Math.round(options.fileSizeMB * 100) / 100, load_target: options.targetKind,
      load_path: 'site-context', total_elapsed_ms: Math.round(performance.now() - options.totalStartTime), was_hidden: options.wasHidden,
    }, snapshotFromGeometry(options.fileSizeMB, payload.geometryResult), options.trace);
    settleLoadUi(LOAD_COMPLETE);
  } catch (error: unknown) {
    if (isStale()) return;
    console.error('[site-context] reading failed:', error);
    const code = error instanceof SiteContextFormatError ? 'format' : 'failed';
    options.onError(code, error instanceof Error ? error.message : String(error));
    settleLoadUi();
  } finally {
    siblingDecodeLease?.release();
    if (!adopted) lease?.release();
  }
}

/** Identity is an admission declaration, never inferred from catalogue bounds. */
function terrainReplacementOf(layer: SiteContextLayer): { compatibilityKey: string; sourceId: string } | undefined {
  const value = layer.provenance?.terrainReplacement;
  if (layer.kind !== 'terrain' || !value || typeof value !== 'object' || Array.isArray(value)) return;
  const { compatibilityKey, sourceId } = value;
  if (typeof compatibilityKey === 'string' && compatibilityKey.length > 0 && compatibilityKey.length <= 512
    && typeof sourceId === 'string' && sourceId.length > 0 && sourceId.length <= 512) return { compatibilityKey, sourceId };
}
