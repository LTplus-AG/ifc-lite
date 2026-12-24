/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-baking an already-loaded federation against the current anchor.
 *
 * `realignFederation` (useIfcFederation.ts) is the caller; the loop lives here
 * so it can be driven without a React store, and because federationAlign.ts is
 * already over the module-size guideline.
 *
 * Three rules this module exists to keep:
 *
 *  1. **"Do not align" is not "do not restore".** The anchor must never be
 *     ALIGNED — it defines the frame — but it must be RESTORED if it was ever
 *     aligned as a non-anchor. Switching the anchor X → A bakes X's geometry
 *     into A's frame; switching back to X used to `continue` past X before the
 *     restore step, leaving X defining a frame its own vertices are not in and
 *     every other model aligned to a frame X had left (#2007).
 *
 *  2. **The anchor is restored BEFORE anything is aligned into it.** The frame
 *     a model lands in is the anchor's `CoordinateInfo` (its RTC/shift choice),
 *     and alignment REPLACES that field on the model it re-bakes. So an anchor
 *     still carrying the previous anchor's `CoordinateInfo` hands every other
 *     model the wrong destination — restoring the anchor's vertices but reading
 *     its frame first fixes half the bug and hides the other half.
 *
 * The restore covers the whole set alignment touches: positions, normals,
 * per-mesh local-frame origins, coordinateInfo, per-entity world boxes and the
 * instanced-only world boxes. #2005 fixed two cases of a restore path covering
 * less than the alignment wrote and the origins were a third (found by running
 * the real `Building-Architecture.ifc` + `Infra-Bridge.ifc` federation through
 * two anchor switches), so capture and restore are defined next to each other
 * here and cannot answer different questions.
 *
 *  3. **Nothing is written while a model is still being computed.** Another
 *     map projection may have to be downloaded first, and the models stay
 *     editable meanwhile. Every model is restored and aligned in a copy, and
 *     all of them are published in one synchronous step, their records in one
 *     store update with the frame they now stand in. An edit in between, of a
 *     shape or of a georeference, lands on models that still stand and are
 *     recorded as before; the pass sees that what it started from was
 *     replaced, and starts over (#14950).
 */

import { ifcSharedVerticalDatumApplied, modelUnknownVerticalPolicy } from './ifcGeorefAssumptions.js';
import type { FederatedModel, PreAlignmentSnapshot } from '../../store/index.js';
import type { ModelSpatialReference } from '@ifc-lite/geometry';
import { InstanceAlignmentPass, type MeasureInstances } from '../../lib/geo/instance-alignment.js';
import type { GeorefMutationDataLike } from '../../lib/geo/effective-georef.js';
import { alignGeometryToReference, alignmentReferenceRecord, type ModelSpatialPlacement } from './federationAlign.js';
import {
  capturePreAlignment,
  publishStagedGeometry,
  restorePreAlignment,
  stageGeometry,
  type AlignableGeometry,
} from './federationPreAlignment.js';
import { canonicalRendererPlacement } from './federationCanonicalReference.js';
import {
  applyLandXmlRenderedLineUpdates,
  buildLandXmlRenderedLineUpdates,
  clearLandXmlRenderedLineUpdates,
  type LandXmlRenderedLineUpdate,
} from './landXmlSpatialLines.js';
import type { LandXmlTinDocument } from './landXmlSemantics.js';

export { capturePreAlignment, restorePreAlignment } from './federationPreAlignment.js';

/** The part of a federated model this module reads and writes. */
export interface RealignableModel {
  /** Only compared: another data store is another file or another version of it. */
  ifcDataStore?: unknown;
  geometryResult?: AlignableGeometry | null;
  preAlignment?: PreAlignmentSnapshot;
  federationAlignmentStatus?: FederatedModel['federationAlignmentStatus'];
  alignmentReference?: FederatedModel['alignmentReference'];
  alignmentSource?: FederatedModel['alignmentSource'];
  instanceAlignment?: FederatedModel['instanceAlignment'];
  spatialReference?: ModelSpatialReference;
  landXmlDocument?: LandXmlTinDocument;
  landXmlAssumptionsApplied?: FederatedModel['landXmlAssumptionsApplied'];
  ifcSharedVerticalDatumAssumed?: FederatedModel['ifcSharedVerticalDatumAssumed'];
}

/** What a pass writes into a model's record. */
export type RealignPatch = Omit<Partial<RealignableModel>, 'ifcDataStore'>;

/** How each model fared, for the caller's summary toast. */
export interface RealignCounts {
  aligned: number;
  reprojected: number;
  skipped: number;
  failed: number;
}

export interface RealignFederationParams<M extends RealignableModel> {
  /** Every model, or a function that reads them as they are now. Only the function lets a pass see an edit. */
  models: ReadonlyArray<readonly [string, M]> | (() => ReadonlyArray<readonly [string, M]>);
  anchorModelId: string;
  /** Snapshot of the user's current IFC height-system choice. Off by default. */
  assumeIfcSharedVerticalDatum?: boolean;
  /**
   * The anchor record selected when this request was queued. A queued pass
   * must never adopt another file under the same ID as its destination.
   */
  anchorModel: M;
  /**
   * A model's OWN georeference in the frame its `geometryResult` states, or
   * null when it has none (a non-anchor is then left in its own frame and
   * counted as skipped). Called with the restored copy, because the georef
   * reads its `coordinateInfo`, and with the model's georeference edits as
   * they were when the attempt began.
   */
  resolveGeoref: (modelId: string, model: M, edits: GeorefMutationDataLike | undefined) => ModelSpatialPlacement | null;
  /** Every model's georeference edits as they are now, in a map that later edits replace. */
  georefEdits?: () => ReadonlyMap<string, GeorefMutationDataLike>;
  /**
   * Bring along what stands beside the models and can fail, such as the scans
   * on the GPU. Runs when every model is ready, before anything of them is
   * written: if it throws, all of them stay as they were.
   */
  prepare?: (anchorGeoref: ModelSpatialPlacement) => void;
  /**
   * Write every model's record and the frame they now share, in ONE store
   * update: whoever listens to the store must never see some models recorded
   * in the new frame and others in the old one. The geometry stands already.
   */
  commit: (patches: ReadonlyMap<string, RealignPatch>, anchorGeoref: ModelSpatialPlacement) => void;
  /** A superseded request publishes nothing. */
  isCurrent?: () => boolean;
}

export type RealignFederationResult = {
  stale: false;
  counts: RealignCounts;
  /**
   * The georeference every non-anchor model was actually aligned to: the
   * anchor's own, read in its restored frame. Reported so the caller names the
   * right CRS in its summary.
   */
  anchorGeoref: ModelSpatialPlacement;
  /**
   * Every model whose geometry this pass actually MOVED: the anchor when it was
   * restored, plus each non-anchor that was restored out of a previous anchor's
   * frame and/or re-baked into this one. A model that stays where it was
   * (never aligned, or an `identity`/`failed` alignment) is not in here.
   *
   * Two things must be keyed on this rather than on the align counts, because a
   * model can move without being "aligned" — a restored anchor (#2007), or a
   * model restored and then skipped for having no georef:
   *
   *  - `bumpGeometryContentVersion`, or the GPU keeps the old vertex buffers.
   *  - the per-model spatial index (`IfcDataStore.spatialIndex`), a BVH of
   *    WORLD-space mesh bounds that backs `queryByBounds`/`raycast`/
   *    `queryFrustum`. Alignment has never rebuilt it — the loader builds it
   *    once, after load-time alignment — so re-aligning has always left it
   *    describing the previous frame: measured on the real
   *    `Building-Architecture.ifc` + `Infra-Bridge.ifc` federation, a re-align
   *    left the index finding 7 of 78 meshes inside the model's own bounds
   *    (#2013). The caller owns the rebuild because the index hangs off the
   *    data store, which this module deliberately knows nothing about.
   */
  movedModelIds: string[];
} | {
  /** Nothing was published: every model stands and is recorded as before. */
  stale: true;
  /** A newer request took over, the chosen anchor is gone, or the models changed during every attempt. */
  reason: 'superseded' | 'anchor-gone' | 'models-changing';
};

/**
 * How often a pass starts over when models change under it. The first attempt
 * is the one that may wait for a download; the definitions are cached after
 * it, so a second one normally runs through.
 */
export const MAX_REALIGN_ATTEMPTS = 8;

/** The same file with the same source geometry description. An edit replaces the geometry, not these. */
function sameFile(current: RealignableModel, selected: RealignableModel): boolean {
  return current.ifcDataStore === selected.ifcDataStore
    && current.spatialReference === selected.spatialReference
    && current.landXmlDocument === selected.landXmlDocument
    // Without a data store nothing but the geometry tells two files apart.
    && (current.ifcDataStore != null || current.geometryResult === selected.geometryResult);
}

/** What an attempt read of a model. A new name or visibility changes none of it. */
function inputsOf(model: RealignableModel, edits: GeorefMutationDataLike | undefined): readonly unknown[] {
  const geometry = model.geometryResult;
  return [edits, geometry, geometry?.meshes, geometry?.meshes.length, geometry?.coordinateInfo, model.preAlignment,
    model.preAlignment?.coordinateInfo, model.ifcDataStore, model.spatialReference, model.landXmlDocument,
    model.landXmlAssumptionsApplied];
}

/** One model's outcome, computed beside the model and not yet written to it. */
interface StagedModel {
  modelId: string;
  /** What to write into the model's own geometry; absent when it stays where it is. */
  geometry?: { live: AlignableGeometry; staged: AlignableGeometry };
  patch: RealignPatch;
  lines?: LandXmlRenderedLineUpdate[];
  outcome?: keyof RealignCounts;
}

const NO_EDITS: ReadonlyMap<string, GeorefMutationDataLike> = new Map();
const NOT_ALIGNED = { alignmentReference: undefined, alignmentSource: undefined, instanceAlignment: undefined, ifcSharedVerticalDatumAssumed: undefined } as const;

let realignmentTail: Promise<void> = Promise.resolve();

/** One pass at a time: a pass starts from what the one before it published. */
function serializeRealignment<T>(operation: () => Promise<T>): Promise<T> {
  const result = realignmentTail.then(operation, operation);
  realignmentTail = result.then(() => undefined, () => undefined);
  return result;
}

/**
 * Restore every model to its own frame and re-bake the non-anchors into the
 * anchor's. See the module header for the ordering rules.
 */
export function realignFederationModels<M extends RealignableModel>(
  params: RealignFederationParams<M>,
): Promise<RealignFederationResult> {
  return serializeRealignment(() => realignWhenSettled(params));
}

async function realignWhenSettled<M extends RealignableModel>(
  params: RealignFederationParams<M>,
): Promise<RealignFederationResult> {
  const read = () => (typeof params.models === 'function' ? params.models() : params.models);
  const isCurrent = params.isCurrent ?? (() => true);
  const readEdits = params.georefEdits ?? (() => NO_EDITS);
  for (let attempt = 0; attempt < MAX_REALIGN_ATTEMPTS; attempt += 1) {
    if (!isCurrent()) return { stale: true, reason: 'superseded' };
    // Read only now that this pass owns the queue, so it sees the records the
    // pass before it published. The anchor is different: it was selected
    // before queuing, and may have been closed or replaced since (#5048).
    const models = read();
    const anchorModel = models.find(([modelId]) => modelId === params.anchorModelId)?.[1];
    if (!anchorModel || !sameFile(anchorModel, params.anchorModel)) return { stale: true, reason: 'anchor-gone' };
    const edits = readEdits();
    const inputs = new Map(models.map(([modelId, model]) => [modelId, inputsOf(model, edits.get(modelId))]));

    const { anchorGeoref, staged } = await stageFederation(params, models, anchorModel, edits);

    if (!isCurrent()) return { stale: true, reason: 'superseded' };
    // Up to here nothing was written, and from here to the return nothing waits.
    const now = read(), editsNow = readEdits();
    const unchanged = now.length === models.length && now.every(([modelId, model]) => {
      const before = inputs.get(modelId);
      return before !== undefined && inputsOf(model, editsNow.get(modelId)).every((value, i) => value === before[i]);
    });
    if (unchanged) {
      params.prepare?.(anchorGeoref);
      return { stale: false, anchorGeoref, ...publish(staged, anchorGeoref, params.commit) };
    }
  }
  return { stale: true, reason: 'models-changing' };
}

async function stageFederation<M extends RealignableModel>(
  params: RealignFederationParams<M>, models: ReadonlyArray<readonly [string, M]>, anchorModel: M,
  edits: ReadonlyMap<string, GeorefMutationDataLike>,
): Promise<{ anchorGeoref: ModelSpatialPlacement; staged: StagedModel[] }> {
  const { anchorModelId, resolveGeoref } = params;
  // Loaded before anything is staged: without it no model may move, and nothing after the staging waits for it.
  const { measureLoadedInstances } = await import('../../lib/geo/instance-measure.js');
  // The anchor FIRST, and restored rather than skipped (#2007).
  const anchor = stageAnchor(anchorModelId, anchorModel);
  // Extracted from the RESTORED anchor. Replacing just `coordinateInfo` is not
  // equivalent: the IFC adapter's map-absolute guard derives its local
  // operation from that frame, so an operation captured before the restore can
  // align A→B→A through B's neutralised conversion.
  const rawAnchorGeoref = resolveGeoref(anchorModelId, anchor.geometry
    ? { ...anchorModel, geometryResult: anchor.geometry.staged } : anchorModel, edits.get(anchorModelId));
  if (!rawAnchorGeoref) {
    throw new Error('Cannot re-align federation: the restored anchor no longer has a valid spatial reference');
  }
  const anchorGeoref = canonicalRendererPlacement(rawAnchorGeoref);
  const staged = [anchor];
  for (const [modelId, model] of models) {
    if (modelId !== anchorModelId) staged.push(await stageModel(params, modelId, model, anchorGeoref, edits.get(modelId), (map) => measureLoadedInstances(modelId, map)));
  }
  return { anchorGeoref, staged };
}

function stageAnchor(modelId: string, model: RealignableModel): StagedModel {
  const live = model.geometryResult, snapshot = model.preAlignment;
  let geometry: StagedModel['geometry'];
  if (live && snapshot) {
    geometry = { live, staged: stageGeometry(live) };
    restorePreAlignment(geometry.staged, snapshot);
  }
  return {
    modelId, geometry,
    // Snapshot CLEARED, not kept: a restored anchor is its own pre-alignment
    // state, so a surviving snapshot is a second, stale copy of it — which is
    // how every previous defect in this path started. Clearing also restores
    // the invariant the loader documents ("undefined for the anchor itself")
    // and drops the geometry-sized copies.
    patch: { preAlignment: undefined, federationAlignmentStatus: 'anchor', ...NOT_ALIGNED },
    lines: model.landXmlDocument && clearLandXmlRenderedLineUpdates(model.landXmlDocument),
  };
}

async function stageModel<M extends RealignableModel>(
  params: RealignFederationParams<M>, modelId: string, model: M, anchorGeoref: ModelSpatialPlacement,
  edits: GeorefMutationDataLike | undefined, measure: MeasureInstances,
): Promise<StagedModel> {
  const live = model.geometryResult;
  // Say so, rather than leaving the badge from the PREVIOUS anchor. A model
  // with no geometry cannot be aligned against anything, and a stale
  // `same-crs` here reads in the models panel and the basepoint overlay as
  // "aligned to the current anchor" — a claim nothing in this pass made.
  if (!live) return { modelId, patch: { federationAlignmentStatus: 'none', ...NOT_ALIGNED }, outcome: 'skipped' };

  // Lazy-snapshot: a model that joined before federation existed (or as the
  // anchor of a previous federation) was never re-baked, so its current
  // vertices ARE its pre-alignment positions.
  const preAlignment = model.preAlignment ?? capturePreAlignment(live);
  const wasAligned = model.preAlignment !== undefined;
  const staged = stageGeometry(live);
  restorePreAlignment(staged, preAlignment);
  const document = model.landXmlDocument;

  // AFTER the restore: the model's georef reads its `coordinateInfo`, and the
  // one that matters is its own, not the frame it was last baked into.
  const georef = params.resolveGeoref(modelId, { ...model, geometryResult: staged }, edits);
  if (!georef) {
    return {
      modelId, patch: { preAlignment, federationAlignmentStatus: 'none', ...NOT_ALIGNED }, outcome: 'skipped',
      // Skipped by the ALIGNMENT, but the restore still moves it out of the
      // previous anchor's frame.
      ...(wasAligned ? { geometry: { live, staged } } : {}),
      lines: document && clearLandXmlRenderedLineUpdates(document),
    };
  }

  const assumeIfc = !document && params.assumeIfcSharedVerticalDatum === true;
  const unknownVertical = modelUnknownVerticalPolicy(model, georef.spatialReference, anchorGeoref.spatialReference, assumeIfc);
  const instances = new InstanceAlignmentPass(measure);
  const status = await alignGeometryToReference(staged, georef, anchorGeoref, {
    allowEmptyGeometry: document !== undefined,
    unknownVertical,
    instances,
  });
  const aligned = status === 'same-crs' || status === 'reprojected';
  let lines: LandXmlRenderedLineUpdate[] | undefined;
  if (document && status !== 'failed') {
    lines = await buildLandXmlRenderedLineUpdates(document, model.spatialReference ?? georef.spatialReference,
      anchorGeoref.spatialReference, anchorGeoref.coordinateInfo, unknownVertical);
  } else if (document) {
    lines = clearLandXmlRenderedLineUpdates(document);
  }
  return {
    modelId, lines, outcome: status === 'reprojected' || status === 'failed' ? status : 'aligned',
    ...(wasAligned || aligned ? { geometry: { live, staged } } : {}),
    patch: {
      preAlignment,
      federationAlignmentStatus: status,
      // What the selected centreline maps into until the next re-align (#9229).
      alignmentReference: aligned ? alignmentReferenceRecord(anchorGeoref) : undefined,
      alignmentSource: aligned ? georef.spatialReference : undefined,
      instanceAlignment: instances.record(status),
      ifcSharedVerticalDatumAssumed: ifcSharedVerticalDatumApplied(georef.spatialReference, anchorGeoref.spatialReference, status, assumeIfc),
    },
  };
}

/** Write every model at once, without waiting for anything. */
function publish(
  staged: readonly StagedModel[], anchorGeoref: ModelSpatialPlacement, commit: RealignFederationParams<RealignableModel>['commit'],
): { counts: RealignCounts; movedModelIds: string[] } {
  const counts: RealignCounts = { aligned: 0, reprojected: 0, skipped: 0, failed: 0 };
  // Everything written in place comes before the records: a store write tells its subscribers.
  for (const { geometry, lines, outcome } of staged) {
    if (geometry) publishStagedGeometry(geometry.live, geometry.staged);
    if (lines) applyLandXmlRenderedLineUpdates(lines);
    if (outcome) counts[outcome] += 1;
  }
  commit(new Map(staged.map(({ modelId, patch }) => [modelId, patch])), anchorGeoref);
  return { counts, movedModelIds: staged.filter(({ geometry }) => geometry).map(({ modelId }) => modelId) };
}
