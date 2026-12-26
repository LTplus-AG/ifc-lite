/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { realRtcAnchorOf } from '@ifc-lite/geometry/world-frame';
import { meshBearingFrame } from '@/lib/render-frame/meshlessLandXml';
import { sharedRenderFrame } from '@/lib/render-frame/sharedRenderFrame';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import type { FederatedModel, ViewerState } from '@/store';
import { selectAnchorGeoref } from '@/lib/geo/select-anchor-georef';
import { makePlacementManifest, pivotFrameOffset, pivotFrom, resolvePlacementManifest, type PlacementManifest, type PlacementManifestEntry, type PlacementSource } from './manifest.js';
import { placementText, readSavedPlacements, type SavedPlacements, type UnreadablePlacements } from './saved-placements.js';
import { frameUnknown, isLoading, withPivotOffset, type RecordFrames } from './old-records.js';
import { placementFor, rebasePlacementPivots, type ModelPlacement, type PlacementState } from './state.js';
import { equalTranslation, subtractTranslation, ZERO_TRANSLATION, type Translation } from './translation.js';

/** Only coordinate-defining values belong in a frame identity. Descriptions,
 * entity ids and other source metadata do not change the coordinate frame.
 *
 * Deliberately excludes `wasmRtcOffset`: a federation RTC convergence
 * (`convergeFederationRtcFrame`, #4897/#4906) rewrites ONLY that field on an
 * already-loaded model's `CoordinateInfo`; CRS, conversion, `lengthUnitScale`,
 * `originShift` and `buildingRotation` are untouched by it. Keeping it out of
 * this pure function means the live RTC anchor never gets baked into a value
 * that might be pinned (`placementFrameBaseKey`) and later go stale; the
 * live anchor is instead appended uniformly by `placementFrameKey`, outside
 * anything that could ever be a decision made once rather than read fresh. */
export function georeferencedPlacementFrameKey(placement: ModelSpatialPlacement): string {
  const info = placement.coordinateInfo;
  const { source, horizontal, vertical, localToProjected } = placement.spatialReference;
  return JSON.stringify({ spatialReference: {
    source, horizontal: horizontal?.id, vertical: vertical?.id, localToProjected,
  },
    originShift: info?.originShift, rotation: info?.buildingRotation });
}

function placementAnchor(state: ViewerState) {
  // An anchor/georef edit is only a proposal until Re-align actually re-bakes
  // the scene. Start from the loaded source frame; realignment stamps its frame.
  const actualAnchor = [...state.models].find(([, model]) => model.federationAlignmentStatus === 'anchor')?.[0];
  return selectAnchorGeoref({ models: state.models, georefMutations: new Map(), anchorModelIdOverride: actualAnchor });
}

/** The committed workspace anchor, never the currently selected model or an
 * uncommitted georeference edit. Shared by placement identity and references.
 *
 * Falls back to `federationFrameInfo` (`@ifc-lite/geometry/world-frame`),
 * NOT an ad-hoc "earliest model with a `geometryResult`" scan: that rule
 * reports a near-origin model's raw frame whenever it loaded first, which is
 * wrong for a raw point cloud in particular (`rtc-rebase.ts`: point clouds
 * never join the RTC frame, so their own `coordinateInfo` never carries a
 * `wasmRtcOffset` even once the rest of the federation has converged).
 * `federationFrameInfo` is the anchor rule #4897 actually settles on:
 * earliest-loaded model WITH a `wasmRtcOffset`, else earliest with any frame
 * (#4936 review). */
export function placementFrameCoordinateInfo(state: ViewerState) {
  const anchor = placementAnchor(state);
  return anchor?.coordinateInfo ?? sharedRenderFrame(state.models.values(), state.geometryResult);
}

/**
 * The workspace's frame identity, ALWAYS reconstructed from the live
 * `state.models` (via `placementAnchor`), except for one case: once
 * `commitRealignmentFrame` (`realignment-frame.ts`) has recorded an explicit
 * re-alignment in `modelPlacement.realignedFrameKey`, that decision wins.
 * `placementAnchor`/`selectAnchorGeoref` deliberately reads only each
 * model's OWN embedded georeference, never a committed re-alignment (see its
 * comment), so a live recompute cannot rediscover "the user re-aligned this
 * workspace to CRS X" on its own; `realignedFrameKey` is the one piece of
 * this identity that is genuinely decided STATE rather than a derived value.
 *
 * Everything else here is deliberately NOT cached (#4936, rounds 1-3): three
 * different call sites each tried stamping a computed result into
 * `modelPlacement` at their own moment (a commit, a restore), and each time
 * some later anchor change (an RTC convergence, a model removed from the
 * federation) went unreflected because nothing invalidated the stamp. This
 * is not a hot path (`state.models` federations are small; this runs from
 * user actions and effects, never a render loop), so there is nothing to
 * memoize: every call walks `state.models` fresh. */
export function placementFrameBaseKey(state: ViewerState): string {
  if (state.modelPlacement.realignedFrameKey) return state.modelPlacement.realignedFrameKey;
  const anchor = placementAnchor(state);
  return anchor ? georeferencedPlacementFrameKey({
    spatialReference: spatialReferenceFromIfc(anchor.eff), coordinateInfo: anchor.coordinateInfo,
  }) : 'local-engineering:m:z-up';
}

/** `wasmRtcOffset` normalized so `-0` and `0` serialize identically; real
 * IFC-space RTC anchors are never exactly zero on one axis only, but a
 * collision here would silently merge two distinct frames (#4936 review). */
function normalizeRtc(rtc: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const norm = (n: number) => (n === 0 ? 0 : n);
  return { x: norm(rtc.x), y: norm(rtc.y), z: norm(rtc.z) };
}

/**
 * The full frame identity a saved placement is keyed against: the
 * {@link placementFrameBaseKey} (pinned decision or live anchor CRS/conversion)
 * plus whatever RTC anchor the federation is CURRENTLY converged onto, folded
 * in uniformly by {@link withPlacementRtc} and read live on every call,
 * whether the base came from a pin or from `placementAnchor`.
 *
 * The result is always either the bare base or ONE parseable JSON object
 * (never a JSON base with a string suffix bolted on, #4936 round 5 review:
 * a suffix has to be stripped back off by pattern, and any pattern applied to
 * a string that also contains user-authored CRS names can match inside one).
 *
 * A rotation pivot is a workspace POINT, only meaningful in the render frame
 * it was captured in, unlike a translation, which is a difference and so is
 * frame-invariant (see the file header). `convergeFederationRtcFrame`
 * (#4906/#4897) shifts every converged model's render-frame origin, and any
 * live placement pivot with it (`rebasePlacementPivots`), by the same delta.
 * Nothing here is ever cached, so a convergence is reflected on the very
 * next read regardless of what was committed, restored or removed before
 * it: two independently-converged sessions that reach the SAME live anchor
 * compare equal, and two that reach different ones do not, even one that
 * pinned an explicit re-alignment first.
 *
 * `lib/appearance/reference-runtime/frame.ts`'s `engineeringFrame` takes
 * the same `rtc` back out via {@link placementFrameFields} before comparing:
 * an appearance reference stores absolute IFC-world coordinates, so an RTC
 * change alone is deliberately not a frame mismatch for it, only a genuine
 * base change is.
 */
export function placementFrameKey(state: ViewerState): string {
  const rtc = realRtcAnchorOf({ loadedAt: 0, geometryResult: { coordinateInfo: placementFrameCoordinateInfo(state) } });
  const base = placementFrameBaseKey(state);
  return rtc ? withPlacementRtc(base, normalizeRtc(rtc)) : base;
}

const MAX_FRAME_KEY_LENGTH = 8192;

/** A key's JSON-object fields, if it is one, or `undefined` for a bare base
 * (`'local-engineering:m:z-up'`), a malformed or oversized key, or JSON that
 * is not an object. A malformed key is reported, never guessed at: it stays
 * an opaque string every consumer then compares by strict equality only. */
function parseFrameObject(key: string): Record<string, unknown> | undefined {
  if (!key.startsWith('{') || key.length > MAX_FRAME_KEY_LENGTH) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(key); }
  catch (error) {
    console.warn('[Reposition] Invalid coordinate frame key:', error instanceof Error ? error.message : 'invalid JSON');
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>) } : undefined;
}

/** Folds a live RTC anchor into a base as ONE JSON object: the base's own
 * fields plus `rtc` when the base is JSON (georeferenced, or a pin), or
 * `{ base, rtc }` when it is a bare constant (local-engineering). Either way
 * {@link placementFrameBase} recovers the exact base string again. */
function withPlacementRtc(base: string, rtc: { x: number; y: number; z: number }): string {
  return JSON.stringify({ ...(parseFrameObject(base) ?? { base }), rtc });
}

/** The fields of a frame key with the live `rtc` anchor removed, or
 * `undefined` when the key is not a JSON object (see {@link parseFrameObject}).
 * Also normalizes the pre-fix (viewer 1.47.x) georeferenced shape (`rtc` embedded mid-object,
 * see {@link legacyGeoreferencedFrameKey}) to the same rtc-free fields, since
 * JSON.parse does not care where in the object `rtc` sat. */
export function placementFrameFields(key: string): Record<string, unknown> | undefined {
  const fields = parseFrameObject(key);
  if (fields) delete fields.rtc;
  return fields;
}

/** The rtc-free base string a full {@link placementFrameKey} was composed
 * from: the inverse of {@link withPlacementRtc}. A key without `rtc` is
 * returned unchanged, so a base compares equal to its own base. */
export function placementFrameBase(key: string): string {
  const fields = placementFrameFields(key);
  if (!fields) return key;
  const names = Object.keys(fields);
  return names.length === 1 && names[0] === 'base' && typeof fields.base === 'string' ? fields.base : JSON.stringify(fields);
}

/** Viewer 1.47.0 and 1.47.1 (pre-fix main) shipped `georeferencedPlacementFrameKey` embedding the live RTC
 * anchor directly in the base JSON's `rtc` field, between `originShift` and
 * `rotation`, before this fix (#4936) moved it out of the pure base function
 * and into the trailing `rtc` field `placementFrameKey` folds in now (see that
 * function's own header comment). Reproduces that exact shape, field order
 * included (JSON.stringify order is the key's identity), so
 * `restoreWorkspacePlacements` can still find placements a real user already
 * saved under it, released and in production localStorage before this round
 * shipped. When the model has no `buildingRotation`, JSON.stringify omits
 * `rotation` from both and the two strings coincide, so the fallback only
 * ever fires for a rotated building; `restoreWorkspacePlacements` skips it
 * when it equals the current key.
 *
 * Only safe for the GEOREFERENCED case: its base already uniquely
 * identifies a CRS/conversion, so moving `rtc` from a mid-object field to a
 * trailing one is a lossless rename, nothing new collides. There is
 * deliberately no equivalent for the LOCAL-ENGINEERING case: its pre-fix key
 * was the bare constant `'local-engineering:m:z-up'` with no `rtc` at all,
 * which is EXACTLY the collision #4936 reports (every anchor collapsed onto
 * one key). Falling back to that constant here would hand a placement saved
 * under one anchor to a different, incompatible one, i.e. resurrect the
 * reported bug in the name of migrating away from it. Placements saved
 * under that collapsed key stay unreachable; that data was already
 * unreliable before this fix (#4936 round 5 review). */
function legacyGeoreferencedFrameKey(state: ViewerState): string | undefined {
  const anchor = placementAnchor(state);
  if (!anchor) return undefined;
  const crs = anchor.eff.projectedCRS, conversion = anchor.eff.mapConversion, info = anchor.coordinateInfo;
  return JSON.stringify({ crs: crs && { name: crs.name, mapUnitScale: crs.mapUnitScale },
    conversion: conversion && { eastings: conversion.eastings, northings: conversion.northings,
      orthogonalHeight: conversion.orthogonalHeight, xAxisAbscissa: conversion.xAxisAbscissa,
      xAxisOrdinate: conversion.xAxisOrdinate, scale: conversion.scale,
      factorX: conversion.factorX, factorY: conversion.factorY, factorZ: conversion.factorZ },
    lengthUnitScale: anchor.eff.lengthUnitScale, originShift: info?.originShift,
    rtc: info?.wasmRtcOffset, rotation: info?.buildingRotation });
}

const PREFIX = 'ifc-lite:placements:v1:';

/** What a record says of its model's place, to tell whether it is still the one that was written. */
const recordText = ({ translation, rotation, pivotOffset, locked }: PlacementManifestEntry): string =>
  JSON.stringify([translation, rotation?.angle ?? 0, rotation?.pivot ?? ZERO_TRANSLATION, pivotOffset, locked]);

/**
 * Saves the places of this session and returns the models whose record was written, each with its record. The other
 * records stay as they are, or a place would be lost that this session has not read, or that was saved since (#14889).
 * That goes for a model that
 *  - has no place: it was never moved, turned, locked or restored (undo and reset leave a zero place);
 *  - `asSaved` says so of, given what is saved: its place was only read or is saved already. A missing record can mean another
 *    tab discarded the position, so ask even then;
 *  - was read from a record that can be from either of two frames, until a new rotation is set;
 *  - is one of several copies of its source, which cannot be told apart.
 * Throws, and writes nothing, when what is saved is no record this viewer can read.
 */
export function saveWorkspacePlacements(storage: Pick<Storage, 'getItem' | 'setItem'>, state: ViewerState, asSaved: (id: string, record?: string) => boolean = () => false): ReadonlyMap<string, string> {
  const frame = placementFrameKey(state), hashes = [...state.models.values()].map((model) => model.sourceContentHash), { placements } = state.modelPlacement;
  const placed = [...state.models].filter(([id, { sourceContentHash: hash }]) => {
    const placement = placements.get(id);
    return placement && !placement.unread && hash && hashes.indexOf(hash) === hashes.lastIndexOf(hash);
  });
  if (placed.length === 0) return new Map();
  const previous = savedManifest(storage, state);
  const old = previous ? readSavedPlacements(previous, checkStoredPivot(state)).models : [];
  const stored = new Map(old.map((entry) => [entry.sourceContentHash, entry]));
  const written = new Map(placed.filter(([id, model]) => {
    const entry = stored.get(model.sourceContentHash ?? null);
    return !(asSaved(id, entry && recordText(entry)) || (placements.get(id)?.frameUnknown && entry?.rotation?.angle && !entry.pivotOffset));
  }));
  if (written.size === 0) return new Map();
  const manifest = workspacePlacementManifest({ ...state, models: written }, frame, state);
  const records = new Map(manifest.models.map((entry) => [entry.instanceId, recordText(entry)]));
  const incoming = new Set(manifest.models.map((entry) => entry.sourceContentHash));
  const kept = old.filter((entry) => !incoming.has(entry.sourceContentHash));
  // Loaded sources first: one that has not been read yet must not fall to the limit below.
  for (const open of [true, false]) manifest.models.push(...kept.filter((entry) => hashes.includes(entry.sourceContentHash ?? undefined) === open));
  // Sources were checked for uniqueness on read and ambiguous open copies were excluded above.
  manifest.models = manifest.models.slice(0, 1000);
  // A model refreshed from a changed file keeps its id, and so does the record of the file before. Earlier viewers refuse that.
  const ids = new Set<string>();
  for (const entry of manifest.models) {
    if (ids.has(entry.instanceId)) entry.instanceId = `source:${entry.sourceContentHash}`;
    ids.add(entry.instanceId);
  }
  const text = placementText(manifest);
  if (!stillCurrent(storage, state, previous)) throw new Error('Saved positions changed during the merge.');
  storage.setItem(PREFIX + frame, text);
  return records;
}

/** `model` for its pivots: while it has no geometry they are measured from the workspace's frame. */
function standing(model: FederatedModel, state: ViewerState): PlacementSource {
  return model.geometryResult ? model
    : { sourceContentHash: model.sourceContentHash, geometryResult: { coordinateInfo: placementFrameCoordinateInfo(state) ?? undefined } };
}

/** The places of the models of `state` as a file or a record holds them, each heading with the frame its pivot is measured from. */
export function workspacePlacementManifest(state: ViewerState, frame = placementFrameKey(state), workspace = state): PlacementManifest {
  return makePlacementManifest(new Map([...state.models].map(([id, model]) => [id, standing(model, workspace)])), state.modelPlacement.placements, frame);
}

/** The frames as they are now. */
const recordFrames = (state: ViewerState): RecordFrames =>
  ({ workspace: placementFrameCoordinateInfo(state) ?? null, meshBearing: meshBearingFrame(state.models.values()) });

// Check the same rebased pivot on save and restore, even if this tab already moved the model.
function checkStoredPivot(state: ViewerState, frames = recordFrames(state)) {
  return (entry: PlacementManifestEntry) => {
    const matches = [...state.models.values()].filter(model => model.sourceContentHash === entry.sourceContentHash);
    if (matches.length === 1) pivotFrom(withPivotOffset(entry, matches[0], frames), standing(matches[0], state));
  };
}

/** A heading that was restored while its model is loading: the frame the model stands in may not be known yet. */
export interface LoadingPivot {
  entry: PlacementManifestEntry;
  frames: RecordFrames;
  /** The workspace's frame when the record was found. */
  key: string;
  /** From the record's pivot to the model's, as far as known. */
  shift: Translation;
}

const pivotShift = (entry: PlacementManifestEntry, model: FederatedModel, frames: RecordFrames, state: ViewerState) => subtractTranslation(
  withPivotOffset(entry, model, frames).pivotOffset ?? ZERO_TRANSLATION, pivotFrameOffset(standing(model, state)) ?? ZERO_TRANSLATION);

/**
 * The frame of a loading model becomes known while it loads, and with it how an old record is read (#14889). Returns the
 * placements with the pivots of `loading` where they belong now, history included. Has to run in the same step as the
 * model's update: once loaded, the model may be moved right away. `ended` is a model whose load is over whatever its
 * state says. `save` says that a record was read for good in another frame than it was found in, which has none yet.
 */
export function followLoadingPivots(loading: Map<string, LoadingPivot>, state: ViewerState, ended?: string): { modelPlacement: PlacementState; save: boolean } {
  const deltas = new Map<string, Translation>(), read = new Map<string, ModelPlacement['unread']>(), unknown = new Set<string>();
  let save = false;
  for (const [id, kept] of loading) {
    const model = state.models.get(id), placement = state.modelPlacement.placements.get(id);
    if (!model || !placement) { loading.delete(id); continue; }
    const shift = pivotShift(kept.entry, model, kept.frames, state);
    if (!equalTranslation(shift, kept.shift)) deltas.set(id, subtractTranslation(kept.shift, shift));
    if (isLoading(model) && id !== ended) { loading.set(id, { ...kept, shift }); continue; }
    loading.delete(id);
    if (!placement.unread) continue;
    const failed = isLoading(model) || model.loadState === 'error';
    read.set(id, failed ? 'failed' : undefined);
    if (!failed && frameUnknown(kept.entry, model, kept.frames, state.models)) unknown.add(id);
    save ||= !failed && kept.key !== placementFrameKey(state);
  }
  let modelPlacement = rebasePlacementPivots(state.modelPlacement, deltas);
  if (read.size > 0) {
    const placements = new Map(modelPlacement.placements);
    for (const [id, unread] of read) {
      const { unread: _guess, ...placement } = placementFor(modelPlacement, id);
      placements.set(id, unread ? { ...placement, unread } : unknown.has(id) ? { ...placement, frameUnknown: true } : placement);
    }
    modelPlacement = { ...modelPlacement, placements, revision: modelPlacement.revision + 1 };
  }
  return { modelPlacement, save };
}

/** What is saved for the workspace's frame, and the key it was saved for. */
function savedManifest(storage: Pick<Storage, 'getItem'>, state: ViewerState): SavedPlacements | undefined {
  const frame = placementFrameKey(state), text = storage.getItem(PREFIX + frame);
  if (text !== null) return { text, frame };
  // Nothing under the current key: try the pre-#4936 georeferenced key
  // format once, so a real placement saved under viewer 1.47.x is not silently
  // dropped (see `legacyGeoreferencedFrameKey`). `frame` is then the
  // legacy string itself, matching `manifest.frameKey` as saved, not the
  // current one; the next save writes everything back under the current key.
  // Never behind an explicit re-alignment pin: the legacy key is derived from
  // the anchor's OWN embedded georef, i.e. the frame the workspace was
  // re-aligned AWAY from, so a manifest found under it holds pivots for a
  // different CRS than the pinned one (#4936 round 6 review).
  const legacy = state.modelPlacement.realignedFrameKey ? undefined : legacyGeoreferencedFrameKey(state);
  const old = legacy && legacy !== frame ? storage.getItem(PREFIX + legacy) : null;
  return legacy && old !== null ? { text: old, frame: legacy } : undefined;
}

// Recheck after preparing the replacement, including when the original was absent or used a legacy key.
function stillCurrent(storage: Pick<Storage, 'getItem'>, state: ViewerState, expected?: SavedPlacements): boolean {
  const current = savedManifest(storage, state);
  return current?.frame === expected?.frame && current?.text === expected?.text;
}

export function discardUnreadablePlacements(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, state: ViewerState, problem: UnreadablePlacements): boolean {
  const { frame } = problem.saved;
  const key = PREFIX + frame;
  const legacy = state.modelPlacement.realignedFrameKey ? undefined : legacyGeoreferencedFrameKey(state);
  // Keep an empty record only when removing the key would bring back older positions.
  const replacement = problem.remaining ?? (legacy && frame !== legacy && storage.getItem(PREFIX + legacy) !== null
    ? placementText(makePlacementManifest(new Map(), new Map(), frame)) : undefined);
  if (!stillCurrent(storage, state, problem.saved)) return false;
  if (replacement !== undefined) storage.setItem(key, replacement);
  else storage.removeItem(key);
  return true;
}

/** The saved places of the models that have none yet. Headings of models that are still loading are put into `loading`, for {@link followLoadingPivots}.
 * `ended` names the models whose load is over whatever their state says, with their `loadedAt`. */
export function restoreWorkspacePlacements(storage: Pick<Storage, 'getItem'>, state: ViewerState, loading?: Map<string, LoadingPivot>, ended?: ReadonlyMap<string, number>, notify?: (problem: UnreadablePlacements) => void): Map<string, ModelPlacement> {
  const saved = savedManifest(storage, state);
  if (!saved) return new Map();
  const frames = recordFrames(state);
  const manifest = readSavedPlacements(saved, checkStoredPivot(state, frames), notify ?? (problem => console.warn(problem.message)));
  const marks = new Map<string, Pick<ModelPlacement, 'unread' | 'frameUnknown'>>();
  manifest.models = manifest.models.flatMap((record) => {
    const models = [...state.models].filter(([, model]) => model.sourceContentHash === record.sourceContentHash);
    if (record.sourceContentHash === null || models.length !== 1) return [];
    const [id, model] = models[0], entry = withPivotOffset(record, model, frames);
    if (state.modelPlacement.placements.has(id)) return [];
    const old = !!record.rotation?.angle && !record.pivotOffset, over = !!ended?.has(id) && ended.get(id) === model.loadedAt;
    if (loading && entry.rotation?.angle && isLoading(model) && !over) {
      loading.set(id, { entry: record, frames, key: placementFrameKey(state), shift: pivotShift(record, model, frames, state) });
      if (old) marks.set(id, { unread: 'loading' });
    } else if (old && (model.loadState === 'error' || (over && isLoading(model)))) marks.set(id, { unread: 'failed' });
    else if (frameUnknown(record, model, frames, state.models)) marks.set(id, { frameUnknown: true });
    return [entry];
  });
  const restored = resolvePlacementManifest(manifest, new Map([...state.models].map(([id, model]) => [id, standing(model, state)])), saved.frame);
  for (const [id, mark] of marks) { const placement = restored.get(id); if (placement) restored.set(id, { ...placement, ...mark }); }
  return restored;
}
