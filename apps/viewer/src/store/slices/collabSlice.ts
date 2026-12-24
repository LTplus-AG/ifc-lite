/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collaboration slice (M1 scaffolding).
 *
 * Owns the live `CollabSession`, the local ephemeral identity, the resolved
 * access role, and the presence roster. This is the viewer-side counterpart
 * to `@ifc-lite/collab`; see `docs/guide/collaboration.md` and
 * `docs/architecture/collaboration.md`.
 */

import type { StateCreator } from 'zustand';
// IMPORTANT: only *type* imports from '@ifc-lite/collab' at module scope so the
// heavy collab runtime stays code-split out of the main bundle.
import type { LocalPlacement, ModelSlotRef, UserIdentity } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '../index.js';
import { loadOrCreateIdentity } from '@/lib/collab/identity';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile } from '@/lib/collab/placement-into-file';
import { placementPoints } from '@/lib/collab/placement-point';
import {
  roomEntityTargetForPath,
  roomMutationViewFor,
  roomStoreFor,
} from '@/lib/collab/room-model-target';
import { noteSent, noteTheirs, type SentPart } from '@/lib/collab/sent-edits';
import { roomSlotRef } from '@/lib/collab/model-slot-ref';
import { beginCollabAttempt, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { resolve as translate } from '@/i18n/registry';
import { toast } from '@/components/ui/toast';
import { watchUnsentEdits } from './unsent-edit-watch.js';
import { toGlobalIdFromModels } from '../globalId.js';
import { movesInFile } from '@/lib/model-placement/move-element';
import type { CollabSessionRuntime, CollabSlice } from './collabSlice.types.js';
import {
  applyCollabRotateEntity,
  applyCollabTranslateEntity,
  applyMirroredPlacementEdit,
  readRoomEntityPlacement,
  roleCanComment,
  roleCanEdit,
  runMirrorEntityCreate,
  runMirrorEntityRestore,
  runMirrorEntityGeometry,
} from './collabSlice.mirrors.js';
import { moveAlongModel, reconcilePlacement, takeEarlierPlacements } from './collabSlice.placement.js';
import {
  attachCollabAnnotations,
  bootstrapCollabSession,
  createCollabRestState,
  kickCollabRoomPeer,
  revokeCollabRoomLink,
  runOwnerSeedPhase,
  runRecipientReconstructPhase,
  teardownCollabSession,
  updateCollabIdentityState,
} from './collabSlice.session.js';

export type {
  CollabRole,
  CollabSeedInput,
  CollabSeedModel,
  CollabSlice,
  CollabStatus,
  StartCollabOptions,
} from './collabSlice.types.js';
export { roleCanEdit } from './collabSlice.mirrors.js';

let collabSessionRuntime: CollabSessionRuntime | null = null;
const took = (get: () => ViewerState, modelId: string, store: IfcDataStore, entityId: number, part: SentPart): void =>
  noteSent(() => get().getMutationView(modelId), store, entityId, part);

export const createCollabSlice: StateCreator<ViewerState, [], [], CollabSlice> = (set, get, api) => ({
  ...createCollabRestState(),
  collabIdentity: loadOrCreateIdentity(),

  setCollabPanelVisible: (collabPanelVisible) => set({ collabPanelVisible }),
  setCollabIdentity: (patch) => updateCollabIdentityState(set, get, patch),

  startCollab: async ({ roomId, role, token, seed }) => {
    get().stopCollab();
    const attempt = beginCollabAttempt(roomId);
    const current = () => attempt.live;
    const roomModels = new Map<string, ModelSlotRef>();
    seed?.models.forEach((m, index) => roomModels.set(m.modelId, roomSlotRef(index)));
    set({
      collabConnecting: true,
      collabRoomId: roomId,
      collabRoomModels: roomModels,
      collabRole: role,
      collabSelfToken: token ?? null,
      collabSeedPhase: seed ? 'syncing' : 'none',
      collabSeedProgress: null,
    });

    if (!get().canCollabEdit()) {
      get().setEditEnabled(false);
    }

    const identity = get().collabIdentity;
    const user: UserIdentity = { id: identity.id, name: identity.name, color: identity.color };
    const bootstrapped = await bootstrapCollabSession({
      attempt, roomId, role, token, user, set,
      onRuntimeLoaded: (loaded) => { collabSessionRuntime = loaded; },
    });
    if (!bootstrapped || !current()) return;

    const { session, apis, rt } = bootstrapped;
    if (seed) {
      // Loaded lazily so the collab feature stays code-split.
      const { parseIfcxViewerModel } = await import('@/hooks/ingest/viewerModelIngest');
      if (!current()) return;
      await runOwnerSeedPhase({
        bootstrapped, seed, roomId, token, roomModels, isCurrent: current, get, set,
        parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false }),
      });
    } else {
      await runRecipientReconstructPhase({
        bootstrapped, attempt, roomId, token, isCurrent: current, get, set,
        loadParseIfcx: async () => {
          const { parseIfcxViewerModel } = await import('@/hooks/ingest/viewerModelIngest');
          return (buffer, knownIds) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false, knownIds });
        },
        reconcile: (modelId, store, entityId, placement) => {
          reconcilePlacement(attempt, get, set, modelId, store, session.doc, entityId, placement);
        },
      });
    }

    if (!current()) return;
    const rejectRemoteWrite = (rejected: string) => {
      console.warn('[collab] rejected remote write:', rejected);
      set({ collabGeometryNotice: `A collaborative edit could not be applied: ${rejected}` });
    };
    const onPlacement = (modelId: string, entityId: number, placement: LocalPlacement) => {
      const store = roomStoreFor(get(), modelId);
      if (!store) return;
      reconcilePlacement(attempt, get, set, modelId, store, session.doc, entityId, placement);
      get().invalidateHistoryForEntity(modelId, entityId);
      set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
    };
    const { attachRemoteApply } = rt;
    const detachRemoteApply = attachRemoteApply(apis.doc, session, (path) => roomEntityTargetForPath(get(), path), noteTheirs((modelId) => roomMutationViewFor(get(), modelId) ?? null, {
      isLocallyDeleted: (modelId, entityId) => roomMutationViewFor(get(), modelId)?.isDeleted(entityId) ?? false,
      onRejectedWrite: rejectRemoteWrite,
      onEntityCreate: ({ modelId, store }, entityPath, ifcClass, attributes, sourceExpressId) => {
        const view = roomMutationViewFor(get(), modelId);
        const write = view && rt.createRemoteOverlayEntity(store, view, entityPath, ifcClass, attributes, rejectRemoteWrite, sourceExpressId);
        return write ? () => { write(); set((s) => ({ mutationVersion: s.mutationVersion + 1 })); } : null;
      },
      onProperty: (modelId, entityId, pset, prop, value, type, dataType) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.setProperty(entityId, pset, prop, value, type, undefined, false, dataType);
        get().invalidateHistoryForEntity(modelId, entityId);
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onPropertyDelete: (modelId, entityId, pset, prop) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.deleteProperty(entityId, pset, prop);
        get().invalidateHistoryForEntity(modelId, entityId);
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onPsetDelete: (modelId, entityId, pset) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.deletePropertySet(entityId, pset);
        get().invalidateHistoryForEntity(modelId, entityId);
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onAttribute: (modelId, entityId, attrName, value) => {
        const view = roomMutationViewFor(get(), modelId), store = roomStoreFor(get(), modelId);
        if (!view || !store) return;
        const rejected = rt.applyRemoteAttribute(view, store, entityId, attrName, value);
        if (rejected) return rejectRemoteWrite(rejected);
        get().invalidateHistoryForEntity(modelId, entityId);
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onPlacement,
      onEntityDelete: (modelId, entityId) => {
        const store = roomStoreFor(get(), modelId);
        if (!store) return;
        if (!rt.deleteRemoteOverlayEntity(store, roomMutationViewFor(get(), modelId), entityId)) return;
        const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
        get().hideEntities([globalId]);
        get().invalidateHistoryForEntity(modelId, entityId);
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
    }));

    if (seed) takeEarlierPlacements(get, apis, session.doc, onPlacement);
    const detachSpatial = rt.attachRoomSpatialContextMirror(api, session);
    const stopWatch = watchUnsentEdits(api, () => toast.info(translate('notices.collab.editsNotShared')));
    attempt.onRetire(() => { detachRemoteApply(); detachSpatial(); stopWatch(); });
    attachCollabAnnotations(attempt, session, apis, rt, get);

    set({
      collabSession: session,
      collabStatus: session.status(),
      collabConnecting: false,
      collabSelfToken: token ?? null,
      collabDraftBaseline: session.captureDocState(),
      collabPeersSinceBaseline: get().collabPeers.length > 0,
    });
  },

  stopCollab: () => teardownCollabSession(set, get),

  resetCollabDraftBaseline: () => {
    const session = get().collabSession;
    if (session) set({ collabDraftBaseline: session.captureDocState(), collabPeersSinceBaseline: get().collabPeers.length > 0 });
  },

  setCollabLastShareToken: (token) => set({ collabLastShareToken: token }),

  consumeCollabGeometryNotice: () => {
    const notice = get().collabGeometryNotice;
    if (notice) set({ collabGeometryNotice: null });
    return notice;
  },

  revokeCollabLink: () => revokeCollabRoomLink(get),
  kickPeer: (clientId) => kickCollabRoomPeer(get, clientId),
  canCollabEdit: () => roleCanEdit(get().collabRole),
  canCollabComment: () => roleCanComment(get().collabRole),

  mirrorPropertyEdit: (modelId, entityId, psetName, propName, value, valueType, dataType) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId), docApi = liveCollabAttempt()?.apis?.doc, rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    if (rt.mirrorProperty(docApi, session, store, entityId, psetName, propName, value, valueType, dataType)) took(get, modelId, store, entityId, { kind: 'property', set: psetName, name: propName });
  },

  mirrorPropertyDelete: (modelId, entityId, psetName, propName) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId), docApi = liveCollabAttempt()?.apis?.doc, rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    if (rt.mirrorPropertyDelete(docApi, session, store, entityId, psetName, propName)) took(get, modelId, store, entityId, { kind: 'property', set: psetName, name: propName });
  },

  mirrorPropertySet: (modelId, entityId, psetName) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId), docApi = liveCollabAttempt()?.apis?.doc, rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    const sets = get().getMutationView(modelId)?.getForEntity(entityId).filter(({ name }) => name === psetName);
    if (sets && rt.mirrorPropertySet(docApi, session, store, entityId, psetName, sets)) took(get, modelId, store, entityId, { kind: 'property-set', set: psetName });
  },

  mirrorAttributeEdit: (modelId, entityId, attrName, value) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId), docApi = liveCollabAttempt()?.apis?.doc, rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    if (rt.mirrorAttribute(docApi, session, store, entityId, attrName, value)) took(get, modelId, store, entityId, { kind: 'attribute', name: attrName });
  },

  mirrorPlacementEdit: (modelId, entityId, deltaIfc, deltaYaw = 0) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    const rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    return applyMirroredPlacementEdit({ session, store, attempt, apis, rt, models: get().models, modelId, entityId, deltaIfc: moveAlongModel(get(), modelId, entityId, deltaIfc), deltaYaw });
  },

  readCollabPlacement: (modelId, entityId) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const apis = liveCollabAttempt()?.apis;
    if (!session || !store || !apis) return null;
    return readRoomEntityPlacement(session, store, apis, entityId);
  },

  collabTranslateEntity: (modelId, entityId, deltaIfc) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt(), apis = attempt?.apis, rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    return applyCollabTranslateEntity({
      session, store, apis, rt, entityId, deltaIfc,
      reconcile: (next) => reconcilePlacement(attempt, get, set, modelId, store, session.doc, entityId, next),
    });
  },

  collabRotateEntity: (modelId, entityId, deltaYaw) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt(), apis = attempt?.apis, rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    return applyCollabRotateEntity({
      session, store, apis, rt, entityId, deltaYaw,
      reconcile: (next) => reconcilePlacement(attempt, get, set, modelId, store, session.doc, entityId, next),
    });
  },

  mirrorEntityRemove: (modelId, entityId) => {
    const store = roomStoreFor(get(), modelId);
    const session = get().collabSession, attempt = liveCollabAttempt(), docApi = attempt?.apis?.doc, rt = collabSessionRuntime;
    if (!session || !store || !attempt || !docApi || !rt || !get().canCollabEdit()) return;
    rt.mirrorEntityDelete(docApi, session, store, entityId);
    // The room holds this deletion, or it never had the record: either way nothing is left to send.
    took(get, modelId, store, entityId, { kind: 'record' });
    const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
    attempt.placementAppliedLoc.delete(globalId);
    attempt.placementAppliedYaw.delete(globalId);
    // `placementInFile` stays: undoing the deletion brings back the edits that hold it (#14949).
  },

  mirrorEntityRestore: (modelId, entityId) => {
    const session = get().collabSession, store = roomStoreFor(get(), modelId), attempt = liveCollabAttempt(), apis = attempt?.apis, rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    if (!runMirrorEntityRestore({ session, store, attempt, apis, rt, models: get().models, modelId, entityId })) return false;
    took(get, modelId, store, entityId, { kind: 'record' });
    return true;
  },

  mirrorEntityCreate: (modelId, entityId, ifcType, guid, mesh, initialAttributes, sourceExpressId) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    if (!session || !store || !attempt || !apis || !get().canCollabEdit()) return;
    attempt.placementInFile.delete(toGlobalIdFromModels(get().models, modelId, entityId)); // of an earlier element with this id
    runMirrorEntityCreate({
      session, store, attempt, apis, getRuntime: () => collabSessionRuntime,
      setGeometryNotice: (msg) => set({ collabGeometryNotice: msg }),
      entityId, ifcType, guid, mesh, point: placementPoints(get(), modelId)(entityId), initialAttributes, sourceExpressId,
    });
    if (pathForEntity(store, entityId)) took(get, modelId, store, entityId, { kind: 'record' });
  },

  mirrorEntityGeometry: (modelId, entityId, meshes) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const geom = attempt?.apis?.geom;
    if (!session || !store || !attempt || !geom || !attempt.hasBlobStore() || meshes.length === 0) return;
    if (!get().canCollabEdit()) return;
    runMirrorEntityGeometry({
      session, store, attempt, geom, getRuntime: () => collabSessionRuntime,
      setGeometryNotice: (msg) => set({ collabGeometryNotice: msg }),
      models: get().models, modelId, entityId, meshes, point: placementPoints(get(), modelId)(entityId),
    });
    // A mesh made from the file is without the moves the file could not take: draw all of them again, and none twice (#14913).
    const path = hasOwnFile(store) && pathForEntity(store, entityId), placement = path && attempt.apis?.placement.getEntityPlacement(session.doc, path);
    if (!placement) return;
    movesInFile(get, modelId)(new Set([toGlobalIdFromModels(get().models, modelId, entityId)]));
    reconcilePlacement(attempt, get, set, modelId, store, session.doc, entityId, placement);
  },

  mirrorAnnotationUpsert: (annotation) => {
    const session = get().collabSession;
    const api = liveCollabAttempt()?.apis?.annotation;
    const rt = collabSessionRuntime;
    if (!session || !api || !rt || !get().canCollabComment()) return;
    session.transact(() => api.createAnnotation(session.doc, annotation.id, rt.annotationToCrdtFields(annotation)));
  },

  mirrorAnnotationDelete: (id) => {
    const session = get().collabSession;
    const api = liveCollabAttempt()?.apis?.annotation;
    if (!session || !api || !get().canCollabComment()) return;
    session.transact(() => api.deleteAnnotation(session.doc, id));
  },
});
