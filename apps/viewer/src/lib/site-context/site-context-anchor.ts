/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where "Load site context" fetches around: the centre of a georeferenced
 * model in EPSG:2056, and whether the model can host Swiss site context at
 * all. Refusals carry a reason the UI turns into an action (open the
 * georeference editor) or an explanation; nothing is guessed, and there is no
 * manual placement mode.
 */

import { localViewerToProjected, type ModelSpatialReference } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel, type ViewerState } from '@/store';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { placementSnapshot, placementSnapshotIsCurrent } from '@/lib/model-placement/placement-snapshot';
import type { ModelRotation } from '@/lib/model-placement/rotation';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import type { Translation } from '@/lib/model-placement/translation';
import { mapUnitAssumedMetres } from '@/lib/geo/ifc-spatial-reference';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef';
import { extractModelSpatialPlacement, findReferenceSpatialModel, type ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import { siteContextHeightRefusal } from '@/hooks/ingest/ifcGeorefAssumptions';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneReadFor } from '@/lib/geometry-backing/stored-scene-read';
import { modelEgid, modelFootprint } from './site-context-subject';

/** Switzerland and Liechtenstein in LV95, generously: swisstopo's terrain and cadastre cover this. */

export type SiteContextAnchor =
  | {
    ok: true;
    /** EPSG:2056, easting first. */
    centre: { x: number; y: number };
    /** The EPSG id the model's CRS was taken to be from a well-known name, when not stated as a literal code. */
    crsAssumedFromName?: string;
    /** The model states no vertical datum; its heights will be taken as LN02. */
    heightAssumed: boolean;
    /** The model's MapUnit reads as METRE, which an unreadable MapUnit also does: metres are assumed. */
    mapUnitAssumed: boolean;
    /** The model's own building for the buildings layer: its EGID, else its footprint in EPSG:2056. */
    subject?: { egid?: string; footprint?: Array<Array<{ x: number; y: number }>> };
  }
  | { ok: false; reason: 'not-georeferenced' | 'unknown-crs' | 'position-unknown' | 'outside-switzerland' | 'height-datum' | 'height-unknown' | 'loading' | 'streaming' | 'stale' | 'shapes-unreadable'; detail?: string };

/** The placement a model's geometry is in: the reference it was aligned to, else its own. */
export function modelPlacement(model: FederatedModel, mutations = useViewerStore.getState().georefMutations.get(model.id)): {
  own: ModelSpatialPlacement | null;
  frame: ModelSpatialPlacement | null;
} {
  const own = model.spatialReference && model.geometryResult
    ? { spatialReference: model.spatialReference, coordinateInfo: model.geometryResult.coordinateInfo }
    : model.ifcDataStore && model.geometryResult
      ? extractModelSpatialPlacement(model.ifcDataStore, model.geometryResult.coordinateInfo, mutations)
      : null;
  return { own, frame: model.alignmentReference ?? own };
}

/** Horizontal CRS name and WKT of `modelId`'s active placement frame (stored alignment frame if aligned, else own). */
export function modelFrameCrs(state: ViewerState, modelId: string): { name?: string; wkt?: string } {
  const model = state.models.get(modelId);
  if (!model) return {};
  const mutations = state.georefMutations.get(modelId);
  const { frame, own } = modelPlacement(model, mutations);
  const ref = (frame ?? own)?.spatialReference;
  if (ref) {
    const name = ref.horizontal?.id
      ?? (typeof ref.sourceMetadata?.projectedCrsName === 'string' ? ref.sourceMetadata.projectedCrsName : undefined);
    const wkt = typeof ref.sourceMetadata?.wkt === 'string' ? ref.sourceMetadata.wkt : undefined;
    return { ...(name ? { name } : {}), ...(wkt ? { wkt } : {}) };
  }
  const ownCrs = model.ifcDataStore
    ? getEffectiveGeoreference(model.ifcDataStore, model.geometryResult?.coordinateInfo, mutations)?.projectedCRS
    : undefined;
  if (!ownCrs) return {};
  return { ...(ownCrs.name ? { name: ownCrs.name } : {}), ...(ownCrs.wellKnownText ? { wkt: ownCrs.wellKnownText } : {}) };
}

/** The model's bounding-box centre in its frame's projected CRS. */
function projectedCentre(model: FederatedModel, frame: ModelSpatialPlacement): readonly [number, number, number] | null {
  const bounds = model.geometryResult?.coordinateInfo?.shiftedBounds;
  const point: [number, number, number] = bounds && Number.isFinite(bounds.min.x) && Number.isFinite(bounds.max.x)
    ? [(bounds.min.x + bounds.max.x) / 2, (bounds.min.y + bounds.max.y) / 2, (bounds.min.z + bounds.max.z) / 2]
    : [0, 0, 0];
  return localViewerToProjected(frame.spatialReference, point, totalYupOffset(frame.coordinateInfo));
}

/** Where the model stands now, in its frame's projected CRS, or null without a placement. */
export function modelProjectedCentre(modelId: string): readonly [number, number, number] | null {
  const model = useViewerStore.getState().models.get(modelId);
  const frame = model && modelPlacement(model).frame;
  return frame ? projectedCentre(model, canonicalRendererPlacement(frame)) : null;
}

type Lv95ProjectionResult =
  | { kind: 'lv95'; point: { x: number; y: number } }
  | { kind: 'outside' }
  | { kind: 'position-unknown' };

async function projectToLv95(crs: string, e: number, n: number): Promise<Lv95ProjectionResult> {
  if (crs === 'EPSG:2056') return { kind: 'lv95', point: { x: e, y: n } };
  let proj4: typeof import('proj4');
  let contextProjection: typeof import('./context-projection').contextProjection;
  try {
    [{ default: proj4 }, { contextProjection }] = await Promise.all([
      import('proj4'),
      import('./context-projection'),
    ]);
  } catch (error) {
    console.warn(`[site-context] projection runtime unavailable for ${crs}:`, error);
    return { kind: 'position-unknown' };
  }
  const [from, to] = await Promise.all([contextProjection(crs), contextProjection('EPSG:2056')]);
  if (!from || !to) return { kind: 'position-unknown' };
  try {
    const [x, y] = proj4(from, to, [e, n]);
    if (Number.isFinite(x) && Number.isFinite(y)) return { kind: 'lv95', point: { x, y } };
  } catch (error) {
    console.warn(`[site-context] ${crs} → EPSG:2056 failed:`, error);
  }
  try {
    const [lon, lat] = proj4(from, 'EPSG:4326', [e, n]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) {
      return { kind: 'outside' };
    }
  } catch { /* swallow-ok: non-projectable coordinates fall through to position-unknown */ }
  return { kind: 'position-unknown' };
}

async function toLv95(crs: string, e: number, n: number): Promise<{ x: number; y: number } | null> {
  const result = await projectToLv95(crs, e, n);
  return result.kind === 'lv95' ? result.point : null;
}


function verticalDeclared(reference: ModelSpatialReference): boolean {
  return reference.vertical !== undefined || (typeof reference.sourceMetadata?.verticalDatum === 'string' && reference.sourceMetadata.verticalDatum.trim() !== '');
}

/**
 * The reference a loaded site context is placed against: the federation's
 * reference model, else `fallback`. The section's height statements and the
 * load's refusal both read it, so they always describe the same model.
 */
export function siteContextPlacementReference(fallback?: ModelSpatialReference): ModelSpatialReference | null {
  return findReferenceSpatialModel()?.placement.spatialReference ?? fallback ?? null;
}

export type ResolvedSiteContextAnchor = Extract<SiteContextAnchor, { ok: true }>;

/** Narrow primitive key for `modelId`'s own displayed placement (ignores lock flags and unrelated models). */
export function siteContextPlacementKey(
  state: Pick<ViewerState, 'modelPlacement'>,
  modelId: string,
): string {
  return JSON.stringify([
    state.modelPlacement.realignedFrameKey,
    displayedTranslation(state.modelPlacement, modelId),
    placementFor(state.modelPlacement, modelId).rotation,
  ]);
}

export interface SiteContextAnchorInputs {
  modelId: string;
  models: ViewerState['models'];
  mutations: ViewerState['georefMutations'];
  override: ViewerState['anchorModelIdOverride'];
  hasModel: boolean;
  workspacePlacement: {
    frame: string | null;
    positions: ReadonlyMap<string, Translation>;
    rotations: ReadonlyMap<string, ModelRotation>;
    alignment: boolean | undefined;
  };
  egid: string | undefined;
  shapeRevision: number;
  shapeView: ReturnType<ViewerState['getMutationView']>;
  geometry: FederatedModel['geometryResult'] | undefined;
  data: FederatedModel['ifcDataStore'] | undefined;
  placement: string;
}

// The same check runs after every await and on render. Decode building sets once
// per edit, but only invalidate the lookup when the resulting EGID changes.
type EditView = ReturnType<ViewerState['getMutationView']>;
const buildingIds = new WeakMap<NonNullable<FederatedModel['ifcDataStore']>, {
  view: EditView; revision: number; egid: string | undefined;
}>();

function currentEgid(store: SiteContextAnchorInputs['data'], view: EditView): string | undefined {
  if (!store) return undefined;
  const revision = view?.getMutationRevision() ?? 0;
  const previous = buildingIds.get(store);
  if (previous && previous.view === view && previous.revision === revision) return previous.egid;
  const egid = modelEgid(store, view);
  buildingIds.set(store, { view, revision, egid });
  return egid;
}

/** Immutable store inputs plus placement values, including the federation reference's mutations. */
export function captureSiteContextAnchorInputs(modelId: string): SiteContextAnchorInputs {
  const state = useViewerStore.getState();
  const model = state.models.get(modelId);
  const view = state.getMutationView(modelId);
  const shapeRevision = view?.getShapeRevision() ?? 0;
  const reference = findReferenceSpatialModel();
  const own = model ? modelPlacement(model) : null;
  return {
    modelId, models: state.models, mutations: state.georefMutations, override: state.anchorModelIdOverride,
    hasModel: model !== undefined,
    workspacePlacement: placementSnapshot(state, [modelId], false),
    egid: own?.frame && own.own ? currentEgid(model?.ifcDataStore, view) : undefined,
    // Creating a view on the first label/property edit changes no geometry.
    // Once shapes change, revision numbers are local to that particular view.
    shapeRevision, shapeView: shapeRevision ? view : null,
    geometry: model?.geometryResult, data: model?.ifcDataStore,
    placement: JSON.stringify({
      own, reference, unplaced: model && !own?.own ? unplacedReason(model) : undefined,
      ownEdits: state.georefMutations.get(modelId),
      referenceEdits: reference && state.georefMutations.get(reference.modelId),
    }),
  };
}

/**
 * Whether the site is still the one that was captured. The store also publishes a new `models` map for things that
 * say nothing about it, such as a finished spatial index. Those must not count: the panel would be torn down and
 * rebuilt, and a click that was under way would be lost. The placement covers the model and its reference model.
 */
export function siteContextAnchorInputsCurrent(inputs: SiteContextAnchorInputs): boolean {
  const state = useViewerStore.getState();
  const now = captureSiteContextAnchorInputs(inputs.modelId);
  const placementCurrent = inputs.hasModel
    ? now.hasModel && placementSnapshotIsCurrent(inputs.workspacePlacement, state)
    : !now.hasModel && inputs.workspacePlacement.frame === now.workspacePlacement.frame;
  return placementCurrent && inputs.egid === now.egid
    && inputs.shapeView === now.shapeView && inputs.shapeRevision === now.shapeRevision
    && inputs.geometry === now.geometry && inputs.data === now.data && inputs.placement === now.placement;
}

function sameAnchor(a: ResolvedSiteContextAnchor, b: ResolvedSiteContextAnchor): boolean {
  return a.centre.x === b.centre.x && a.centre.y === b.centre.y
    && JSON.stringify(a.subject ?? null) === JSON.stringify(b.subject ?? null)
    && a.heightAssumed === b.heightAssumed && a.mapUnitAssumed === b.mapUnitAssumed
    && a.crsAssumedFromName === b.crsAssumedFromName;
}

/** Check the full subject as well as the centre, and reject changes during asynchronous projection. */
export async function anchorStillCurrent(modelId: string, captured: ResolvedSiteContextAnchor): Promise<boolean> {
  const inputs = captureSiteContextAnchorInputs(modelId);
  const fresh = await resolveSiteContextAnchor(modelId);
  return siteContextAnchorInputsCurrent(inputs) && fresh.ok && sameAnchor(fresh, captured);
}

/** Revalidate after the lazy loader, and invoke it with the same coherent anchor just checked. */
export async function runForCurrentSiteContextAnchor(
  modelId: string,
  captured: ResolvedSiteContextAnchor,
  ready: Promise<(anchor: ResolvedSiteContextAnchor) => Promise<void>>,
): Promise<void> {
  const run = await ready;
  const inputs = captureSiteContextAnchorInputs(modelId);
  const fresh = await resolveSiteContextAnchor(modelId);
  if (siteContextAnchorInputsCurrent(inputs) && fresh.ok && sameAnchor(fresh, captured)) await run(fresh);
}

/** Without a placement, only a model that has been read in full is known to lack one. */
function unplacedReason(model: FederatedModel): 'streaming' | 'loading' | 'not-georeferenced' {
  if (model.isUnboundedStreaming) return 'streaming';
  return model.loadState === 'pending' || model.loadState === 'streaming-geometry' || model.loadState === 'hydrating-metadata'
    ? 'loading' : 'not-georeferenced';
}

/** Resolve the model `modelId` as a site-context anchor. */
export async function resolveSiteContextAnchor(modelId: string): Promise<SiteContextAnchor> {
  const unread = storedSceneReadFor(modelId);
  if (unread) {
    try { await unread; } catch (error) {
      if (error instanceof ModelShapesUnreadableError) return { ok: false, reason: 'stale' };
      throw error;
    }
  }
  const inputs = captureSiteContextAnchorInputs(modelId);
  const model = inputs.models.get(modelId);
  if (!model) return { ok: false, reason: 'not-georeferenced' };
  const { own, frame } = modelPlacement(model);
  if (!own || !frame) return { ok: false, reason: unplacedReason(model) };
  const crs = frame.spatialReference.horizontal?.id;
  if (!crs) {
    const name = frame.spatialReference.sourceMetadata?.projectedCrsName;
    return { ok: false, reason: 'unknown-crs', detail: typeof name === 'string' ? name : undefined };
  }
  // Check horizontal coverage before Swiss-only LN02 vertical-datum refusals so
  // georeferenced models outside Switzerland (e.g. EPSG:25832 + EPSG:3855) reach
  // WorldwideContextSection instead of failing with a Swiss LN02 refusal.
  // Renderer-space bounds and meshes are east/up/south metres: project them through the canonical
  // renderer frame, as federation does, not a source's native axes or units (#10481 review). The raw
  // `own` reference still answers the CRS-name and map-unit questions below.
  const rendered = canonicalRendererPlacement(frame);
  const projected = projectedCentre(model, rendered);
  const lv95 = projected ? await projectToLv95(crs, projected[0], projected[1]) : { kind: 'position-unknown' as const };
  if (!siteContextAnchorInputsCurrent(inputs)) return { ok: false, reason: 'stale' };
  if (lv95.kind === 'outside') return { ok: false, reason: 'outside-switzerland' };
  // The CRS is named, but its definition or datum grid could not be had, or the coordinates do not fit it.
  if (lv95.kind === 'position-unknown') return { ok: false, reason: 'position-unknown', detail: crs };
  const centre = lv95.point;
  let planSwissContextAtSite: typeof import('@ifc-lite/site-context').planSwissContextAtSite;
  let SiteContextCoverageError: typeof import('@ifc-lite/site-context').SiteContextCoverageError;
  try {
    ({ planSwissContextAtSite, SiteContextCoverageError } = await import('@ifc-lite/site-context'));
  } catch (error) {
    console.warn('[site-context] coverage planner unavailable:', error);
    if (!siteContextAnchorInputsCurrent(inputs)) return { ok: false, reason: 'stale' };
    return { ok: false, reason: 'position-unknown', detail: crs };
  }
  let plan;
  try { plan = await planSwissContextAtSite(centre, 1, ['terrain']); }
  catch (error) {
    if (error instanceof SiteContextCoverageError) return { ok: false, reason: 'outside-switzerland' };
    throw error;
  }
  if (!siteContextAnchorInputsCurrent(inputs)) return { ok: false, reason: 'stale' };
  if (plan.layers.every(layer => layer.status === 'unavailable')) return { ok: false, reason: 'outside-switzerland' };
  // Heights are judged on what the load places against, not on the selected model alone (#10481 review).
  const heights = siteContextPlacementReference(own.spatialReference) ?? own.spatialReference;
  const declaredOther = siteContextHeightRefusal(heights);
  if (declaredOther) return { ok: false, reason: 'height-datum', detail: declaredOther };
  // LN02 is assumed for an IFC model that states no datum; for any other format nothing is assumed.
  if (!verticalDeclared(heights) && heights.sourceMetadata?.format !== 'ifc') return { ok: false, reason: 'height-unknown' };
  const { egid } = inputs;
  let footprint: Array<{ x: number; y: number }> | null = null;
  if (!egid) {
    let ring: Array<[number, number]> | null;
    try {
      ring = await modelFootprint(model, rendered);
    } catch (error) {
      if (error instanceof ModelShapesChangedError) return { ok: false, reason: 'stale' };
      if (error instanceof ModelShapesUnreadableError) return { ok: false, reason: 'shapes-unreadable', detail: error.message };
      throw error;
    }
    if (!siteContextAnchorInputsCurrent(inputs)) return { ok: false, reason: 'stale' };
    const lv95 = ring ? await Promise.all(ring.map(([e, n]) => toLv95(crs, e, n))) : [];
    footprint = lv95.length >= 3 && lv95.every((p) => p !== null) ? lv95 as Array<{ x: number; y: number }> : null;
  }
  if (!siteContextAnchorInputsCurrent(inputs)) return { ok: false, reason: 'stale' };
  return {
    ...(egid ? { subject: { egid } } : footprint ? { subject: { footprint: [footprint] } } : {}),
    ok: true,
    centre,
    ...(own.spatialReference.confidence === 'assumed' && own.spatialReference.horizontal ? { crsAssumedFromName: own.spatialReference.horizontal.id } : {}),
    heightAssumed: !verticalDeclared(heights),
    mapUnitAssumed: mapUnitAssumedMetres(own.spatialReference),
  };
}
