/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { realRtcAnchorOf } from '@ifc-lite/geometry/world-frame';
import { resolveEntityRef, toGlobalIdFromModels, useViewerStore, type ViewerState } from '@/store';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { placementFor } from '@/lib/model-placement/state';
import { MAX_FINGERPRINT, MAX_MODELS, validStudy } from './study-schema';
import type { Study } from './types';

interface ModelIdentity {
  id: string;
  name: string;
  signature: string;
}

function xyz(point: Readonly<{ x: number; y: number; z: number }> | null | undefined) {
  return point ? [point.x, point.y, point.z] : undefined;
}

function solarFrameState(state: ViewerState): ViewerState {
  if (!state.siteContextModels.size) return state;
  const models = new Map(state.models);
  let clearPrimaryGeometry = false;
  for (const id of state.siteContextModels.keys()) {
    if (state.geometryResult && state.models.get(id)?.geometryResult === state.geometryResult) {
      clearPrimaryGeometry = true;
    }
    models.delete(id);
  }
  return { ...state, models, ...(clearPrimaryGeometry ? { geometryResult: null } : {}) };
}

function workspaceIdentity(state: ViewerState) {
  if (state.modelPlacement.preview || state.pendingMeshTranslations?.size) return null;
  const models: ModelIdentity[] = [];
  for (const [id, model] of state.models) {
    // Loaded site-context layers are visual surroundings excluded from solar participation;
    // adding or removing them must not invalidate saved-study fingerprinting or rebinding.
    if (state.siteContextModels.has(id)) continue;
    // Storeless models still enter collectSources as shading geometry and lack source attestation, so fail closed.
    if (!model.ifcDataStore) return null;
    const hash = model.sourceContentHash;
    // Source bytes cannot attest to edits that exist only in the viewer.
    if (!hash || hash.length > 1024 || id.length > 1024 || model.name.length > 1024 ||
        state.dirtyModels.has(id) || state.georefMutations.has(id) || state.getMutationView(id)?.getMutationCount()) return null;

    const { translation, rotation } = placementFor(state.modelPlacement, id);
    const info = model.geometryResult?.coordinateInfo;
    const signature = JSON.stringify([
      model.name, hash, translation, rotation.angle, rotation.angle === 0 ? null : rotation.pivot,
      xyz(info?.originShift), xyz(realRtcAnchorOf(model)), info?.lengthUnitScale, info?.buildingRotation,
      model.tessellationTier, model.skipSmallCuts,
    ]);
    models.push({ id, name: model.name, signature });
  }
  if (!models.length || models.length > MAX_MODELS) return null;
  models.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const frame = placementFrameKey(solarFrameState(state));
  const fingerprint = JSON.stringify([frame, models.map(({ id, signature }) => [id, signature])]);
  return fingerprint.length <= MAX_FINGERPRINT ? { frame, models, fingerprint } : null;
}

function formatFingerprint(
  identity: NonNullable<ReturnType<typeof workspaceIdentity>>,
  participantIds?: readonly string[],
): string {
  if (!participantIds) return identity.fingerprint;
  const known = new Set(identity.models.map(model => model.id));
  const wanted = [...new Set(participantIds)].sort();
  if (!wanted.length || wanted.some(id => !known.has(id))) return '';
  if (wanted.length === identity.models.length) return identity.fingerprint;
  const scoped = JSON.stringify([identity.frame, identity.models.map(({ id, signature }) => [id, signature]), wanted]);
  return scoped.length <= MAX_FINGERPRINT ? scoped : '';
}

/** Includes the original runtime bindings so the saved face owners can be mapped on reload. */
export function modelFingerprint(modelIds?: readonly string[]): string {
  const identity = workspaceIdentity(useViewerStore.getState());
  return identity ? formatFingerprint(identity, modelIds) : '';
}

export function parseBinding(fingerprint: string) {
  let saved: unknown;
  try {
    saved = JSON.parse(fingerprint);
  } catch {
    // swallow-ok: a malformed binding cannot be restored.
    return null;
  }
  if (!Array.isArray(saved) || (saved.length !== 2 && saved.length !== 3) ||
      typeof saved[0] !== 'string' || !Array.isArray(saved[1])) return null;
  const entries = new Map<string, string>();
  const signatures = new Set<string>();
  for (const entry of saved[1]) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [id, signature]: unknown[] = entry;
    if (typeof id !== 'string' || typeof signature !== 'string' || !id || !signature ||
        entries.has(id) || signatures.has(signature)) return null;
    entries.set(id, signature);
    signatures.add(signature);
  }
  if (!entries.size) return null;
  let participants: Set<string>;
  if (saved.length === 3) {
    if (!Array.isArray(saved[2]) || !saved[2].length || saved[2].length > entries.size) return null;
    participants = new Set<string>();
    for (const id of saved[2]) {
      if (typeof id !== 'string' || !entries.has(id) || participants.has(id)) return null;
      participants.add(id);
    }
  } else {
    participants = new Set(entries.keys());
  }
  return { frame: saved[0], entries, participants };
}

function matchModels(
  saved: NonNullable<ReturnType<typeof parseBinding>>,
  identity: NonNullable<ReturnType<typeof workspaceIdentity>>,
) {
  if (saved.frame !== identity.frame || saved.entries.size !== identity.models.length) return null;
  const available = new Map(identity.models.map(model => [model.signature, model]));
  if (available.size !== identity.models.length) return null;
  const bindings = new Map<string, ModelIdentity>();
  for (const [id, signature] of saved.entries) {
    const model = available.get(signature);
    if (!model) return null;
    available.delete(signature);
    bindings.set(id, model);
  }
  return bindings;
}

export function rebindStudy(study: Study): Study | null {
  if (!validStudy(study) || !study.fingerprint) return null;
  const saved = parseBinding(study.fingerprint);
  if (!saved) return null;
  const state = useViewerStore.getState();
  const identity = workspaceIdentity(state);
  if (!identity) return null;
  const bindings = matchModels(saved, identity);
  if (!bindings) return null;
  const participatingNames = new Set([...saved.participants].map(id => bindings.get(id)!.name));
  if (study.models.some(name => !participatingNames.has(name))) return null;

  const receivers = new Map<string, Map<string, number>>();
  for (const face of study.faces) {
    if (!saved.participants.has(face.model)) return null;
    const model = bindings.get(face.model);
    if (!model || !face.guid) return null;
    const ids = receivers.get(model.id) ?? new Map<string, number>();
    ids.set(face.guid, 0);
    receivers.set(model.id, ids);
  }

  // A direct GlobalId index can hide duplicate IFC GlobalIds. Find requested
  // IDs in one pass per model and reject a second owner.
  let rows = 0;
  for (const [modelId, ids] of receivers) {
    const store = state.models.get(modelId)?.ifcDataStore;
    if (!store) return null;
    const table = store.entities;
    rows += table.count;
    if (rows > 5_000_000) return null;
    for (let row = 0; row < table.count; row++) {
      const guid = store.strings.get(table.globalId[row]);
      const prior = ids.get(guid);
      if (prior === undefined) continue;
      const expressId = table.expressId[row];
      if (prior !== 0 || expressId <= 0 || table.getGlobalId(expressId) !== guid) return null;
      const globalId = toGlobalIdFromModels(state.models, modelId, expressId);
      const ref = resolveEntityRef(globalId);
      if (ref.modelId !== modelId || ref.expressId !== expressId) return null;
      ids.set(guid, globalId);
    }
  }

  const faces: Study['faces'] = [];
  for (const face of study.faces) {
    const model = bindings.get(face.model);
    const id = model && receivers.get(model.id)?.get(face.guid);
    if (!model || !id) return null;
    faces.push({ ...face, model: model.id, id });
  }
  const reboundParticipants = [...saved.participants].map(id => bindings.get(id)!.id);
  const fingerprint = formatFingerprint(identity, reboundParticipants);
  if (!fingerprint) return null;
  return { ...study, faces, fingerprint };
}
