/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collaboration slice (M1 scaffolding).
 *
 * Owns the live `CollabSession`, the local ephemeral identity, the resolved
 * access role, and the presence roster. This is the viewer-side counterpart
 * to `@ifc-lite/collab`; see `docs/guide/collaboration.md` for the feature and
 * `docs/architecture/collaboration.md` for the design.
 *
 * What this scaffolding wires up today:
 *   - identity bootstrap (accountless, persisted handle + color),
 *   - session lifecycle (`startCollab` / `stopCollab`),
 *   - status + presence subscriptions feeding the store.
 *
 */

import type { StateCreator } from 'zustand';
import { bindRoomPropertyApi } from '@/lib/collab/room-property-api';
// IMPORTANT: only *type* imports from '@ifc-lite/collab' at module scope. The
// collab runtime (yjs, automerge, providers) is heavy and must stay out of the
// main bundle so the feature ships dark — it is lazy-imported inside
// `startCollab` and code-split into its own chunk.
import type {
  CollabSession,
  LocalPlacement,
  ModelSlotRef,
  PresenceState,
  ProviderKind,
  UserIdentity,
} from '@ifc-lite/collab';
import type { ViewerState } from '../index.js';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { collabServerUrl } from '@/lib/collab/config';
import {
  applyIdentityPatch,
  loadOrCreateIdentity,
  persistIdentity,
} from '@/lib/collab/identity';
import { pathForEntity } from '@/lib/collab/entity-paths';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  roomEntityTargetForPath,
  roomMeshesFor,
  roomMutationViewFor,
  roomStoreFor,
} from '@/lib/collab/room-model-target';
import { roomSlotRef } from '@/lib/collab/model-slot-ref';
import {
  beginCollabAttempt,
  collabAttemptApis,
  liveCollabAttempt,
  type CollabAttempt,
  type CollabAttemptApis,
} from '@/lib/collab/session-attempt';
import type { PlacementSweepApi } from '@/lib/collab/placement-sweep';
import { toGlobalIdFromModels } from '../globalId.js';
import { getEntityCenter } from '@/utils/viewportUtils';
import type { CollabSessionRuntime, CollabSlice } from './collabSlice.types.js';
import {
  applyCollabRotateEntity,
  applyCollabTranslateEntity,
  applyMirroredPlacementEdit,
  readRoomEntityPlacement,
  roleCanComment,
  roleCanEdit,
  runMirrorEntityCreate,
  runMirrorEntityGeometry,
} from './collabSlice.mirrors.js';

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

function pickProvider(): ProviderKind {
  // With a server configured we run both local persistence and live sync;
  // without one we stay local-only (still multi-tab via BroadcastChannel),
  // which is enough to exercise the UI without a backend (plan §5 hosting).
  return collabServerUrl() ? 'indexeddb+websocket' : 'indexeddb';
}

function remotePeers(peers: Record<number, PresenceState>, selfClientId: number): PresenceState[] {
  const out: PresenceState[] = [];
  for (const [clientId, state] of Object.entries(peers)) {
    if (Number(clientId) === selfClientId) continue;
    // Annotate with the awareness clientId so admin actions (kick) can target it.
    out.push({ ...state, clientId: Number(clientId) } as PresenceState);
  }
  return out;
}

/**
 * Move an entity's rendered mesh to reflect `placement`, pushing only the
 * *incremental* renderer-frame translation since this client last reconciled
 * it. Shared by inbound remote apply, the recipient's own collab edit, and the
 * owner's track bookkeeping — so own-edits and remote-edits never double-apply.
 *
 * `entityId` is in `modelId`'s id space at every call site, and `modelId` is
 * one of the ROOM's models — every caller established that first, through
 * `roomStoreFor(get(), modelId)` outbound or `roomEntityTargetForPath` inbound
 * — so the mesh it addresses is `toGlobalIdFromModels(models, modelId, id)`
 * and the pivot comes out of THAT model's meshes (`roomMeshesFor`), never the
 * active model's.
 */

function reconcilePlacementMesh(
  attempt: CollabAttempt,
  get: () => ViewerState,
  modelId: string,
  store: IfcDataStore,
  doc: CollabSession['doc'],
  entityId: number,
  placement: LocalPlacement,
): void {
  const placementApi = attempt.apis?.placement;
  const rt = collabSessionRuntime;
  if (!placementApi || !rt) return;
  const { placementAppliedLoc, placementAppliedYaw } = attempt;
  const path = pathForEntity(store, entityId);
  if (!path) return;
  let baseline = placementApi.getPlacementBaseline(doc, path);
  if (!baseline) {
    // No baseline recorded (un-stamped/legacy room) — establish it at the
    // current placement so this edit's delta is measured from where the mesh
    // actually sits. Idempotent; first writer wins.
    baseline = placement;
    placementApi.setPlacementBaseline(doc, path, baseline);
  }
  // The ROOM model the edit names, not the active one. `entityId` is in that
  // model's id space, and `globalId` is `idOffset + expressId` of a NAMED
  // model: a recipient's room models sit in their own federation ranges while
  // the user's own file sits in another, so a recipient with their own file
  // active would move an unrelated mesh — or none — for an edit that was
  // delivered correctly. The applied bookkeeping is keyed by this global id.
  const globalId = toGlobalIdFromModels(get().models, modelId, entityId);

  // ── Translation ──
  const target = rt.rendererDeltaForPlacement(baseline, placement);
  const applied = placementAppliedLoc.get(globalId) ?? [0, 0, 0];
  const inc: [number, number, number] = [
    target[0] - applied[0],
    target[1] - applied[1],
    target[2] - applied[2],
  ];
  if (
    Math.abs(inc[0]) >= rt.PLACEMENT_EPS ||
    Math.abs(inc[1]) >= rt.PLACEMENT_EPS ||
    Math.abs(inc[2]) >= rt.PLACEMENT_EPS
  ) {
    get().setPendingMeshTranslations(new Map([[globalId, inc]]));
    placementAppliedLoc.set(globalId, target);
  }

  // ── Rotation (yaw about Z = renderer rotation about +Y, same angle) ──
  // Pivot is the entity's bbox centre in renderer world — identical on every
  // client (same geometry), so the live rotation stays consistent across peers.
  const targetYaw = rt.yawOf(placement) - rt.yawOf(baseline);
  const appliedYaw = placementAppliedYaw.get(globalId) ?? 0;
  const incYaw = targetYaw - appliedYaw;
  if (Math.abs(incYaw) >= rt.YAW_EPS) {
    // Same reason as `globalId` above: the pivot is this entity's bbox centre,
    // looked up by the room-model `globalId`, so it has to come out of THAT
    // room model's meshes.
    const meshes = roomMeshesFor(get(), modelId);
    const c = getEntityCenter(meshes, globalId);
    if (c) {
      get().setPendingMeshRotations(
        new Map([[globalId, { angle: incYaw, pivot: [c.x, c.y, c.z] as [number, number, number] }]]),
      );
      placementAppliedYaw.set(globalId, targetYaw);
    }
  }
}
export const createCollabSlice: StateCreator<ViewerState, [], [], CollabSlice> = (set, get, api) => ({
  // Initial state
  collabSession: null,
  collabStatus: 'disconnected',
  collabRoomId: null,
  collabRoomModels: new Map(),
  collabDraftBaseline: null,
  collabPeersSinceBaseline: false,
  collabRole: null,
  collabIdentity: loadOrCreateIdentity(),
  collabPeers: [],
  collabConnecting: false,
  collabSelfToken: null,
  collabLastShareToken: null,
  collabPanelVisible: false,
  collabSeedFailure: null,
  collabSeedPhase: 'none',
  collabSeedProgress: null,
  collabGeometryNotice: null,

  setCollabPanelVisible: (collabPanelVisible) => set({ collabPanelVisible }),
  setCollabIdentity: (patch) => {
    const next = applyIdentityPatch(get().collabIdentity, patch);
    if (!next) return;
    persistIdentity(next);
    set({ collabIdentity: next });
    const session = get().collabSession;
    if (session) {
      const user: UserIdentity = { id: next.id, name: next.name, color: next.color };
      session.presence.setUser(user);
    }
  },

  startCollab: async ({ roomId, role, token, seed }) => {
    // Tear down any existing session first (idempotent join), then open this
    // join's attempt. `attempt.live` — never `collabRoomId === roomId`, which a
    // Leave + rejoin of the SAME room satisfies for the abandoned join too — is
    // the only currency check below; see session-attempt.ts.
    get().stopCollab();
    const attempt = beginCollabAttempt(roomId);
    const current = () => attempt.live;
    // Set the join token up front (not just at the end): setting collabRoomId
    // re-renders subscribers (e.g. ShareDialog) that immediately mint a
    // role-scoped share link, which needs our admin bearer to be available.
    // The models this room's edits belong to, resolved ONCE, before any await
    // inside this function: for an owner they are the models of the share
    // scope, each assigned the room slot of its position in the seed (#4444);
    // for a recipient they are the `room:<roomId>:<slotId>` models the
    // reconstruct registers — one per slot the room turns out to hold, so a
    // recipient's map is published from the reconstruct itself, once the room
    // has synced, and is EMPTY until then. Every later resolution reads this
    // via `@/lib/collab/room-model-target`, never `activeModelId`, which the
    // user can change with two clicks (`upsertModel` does not switch focus,
    // modelSlice.ts). An empty map on a live session fails every resolver
    // closed, which is the correct answer while the room's models are not
    // known or not registered.
    const roomModels = new Map<string, ModelSlotRef>();
    seed?.models.forEach((m, index) => roomModels.set(m.modelId, roomSlotRef(index)));
    set({
      collabConnecting: true,
      collabRoomId: roomId,
      collabRoomModels: roomModels,
      collabRole: role,
      collabSelfToken: token ?? null,
      // An owner's seed is in flight from this very moment, before the session
      // even exists: set in the SAME synchronous set() as `collabRoomId` so no
      // subscriber can observe a room with nothing pending and mint an invite.
      collabSeedPhase: seed ? 'syncing' : 'none',
      collabSeedProgress: null,
    });

    // Role gate: joining as viewer/commenter must drop any edit mode the
    // user had on locally — otherwise the gizmo/geometry card would stay
    // visible (and now also rejected at the action level) in a session
    // where they have no edit rights. setEditEnabled re-checks the role.
    if (!get().canCollabEdit()) {
      get().setEditEnabled(false);
    }

    const identity = get().collabIdentity;
    const user: UserIdentity = { id: identity.id, name: identity.name, color: identity.color };

    let session: CollabSession;
    let collabMod: typeof import('@ifc-lite/collab');
    let apis: CollabAttemptApis;
    let rt: CollabSessionRuntime;
    try {
      // Lazy-load the collab runtime (code-split) — see the import note above.
      const [rawCollab, loadedRuntime] = await Promise.all([
        import('@ifc-lite/collab'),
        import('@/lib/collab/collab-session-runtime'),
        ensureMutationAuthoringRuntime(),
      ]);
      collabSessionRuntime = loadedRuntime;
      rt = loadedRuntime;
      const collab = bindRoomPropertyApi(rawCollab);
      collabMod = collab;
      apis = collabAttemptApis(collab);
      attempt.apis = apis;
      session = await collab.createCollabSession({
        roomId,
        user,
        provider: pickProvider(),
        serverUrl: collabServerUrl() ?? undefined,
        token,
      });
    } catch (err) {
      console.error('[collab] failed to start session:', err);
      // `collabRoomId` / `collabRole` / `collabSelfToken` were set synchronously
      // above, before any session existed, so a UI reading "collabRoomId is set"
      // as "still in the room" (the toolbar indicator, ShareDialog) — and
      // canCollabEdit()/canCollabComment(), which mutationSlice gates every
      // write on — must not keep applying a room/role that never actually
      // started. Only while this attempt is still live: a stale attempt that
      // fails after a Leave + rejoin of the same room must not clear the
      // rejoin's room fields (or its connecting flag) — they are not its own.
      if (current()) {
        attempt.retire();
        set({
          collabConnecting: false,
          collabStatus: 'disconnected',
          collabRoomId: null,
          collabRole: null,
          collabSelfToken: null,
          collabSeedPhase: 'none',
        });
      }
      return;
    }

    // A retired attempt (Leave, or a newer join) disposes the session it just
    // created and stops here.
    if (!attempt.adopt(session)) return;

    const selfClientId = session.clientId;
    session.presence.onUpdate((peers) => {
      const remote = remotePeers(peers, selfClientId);
      set((state) => ({
        collabPeers: remote,
        collabPeersSinceBaseline: state.collabPeersSinceBaseline || remote.length > 0,
      }));
    });
    session.onStatus((status) => set({ collabStatus: status }));
    // Broadcast our role so peers can show it in the roster (advisory; the
    // authoritative role is the server-verified token).
    try {
      session.presence.patch({ role });
    } catch {
      /* swallow-ok: presence may not accept the patch in older runtimes */
    }

    const geomApi = apis.geom;
    // Doc reads for the reconstruct-side placement sweep (placement-sweep.ts).
    const sweepApi: PlacementSweepApi = {
      iterEntities: (doc) => collabMod.iterEntities(doc),
      getEntityPlacement: (doc, path) => collabMod.getEntityPlacement(doc, path),
      getPlacementBaseline: (doc, path) => collabMod.getPlacementBaseline(doc, path),
    };
    // A blob-store factory so a local create can push the new mesh blob into
    // the room later (not just at seed).
    attempt.setBlobStoreFactory(() => rt.createSharedBlobStore(collabMod, collabServerUrl(), token));

    // Owner seeds every model of the share scope into the Y.Doc (plan §4.6
    // seed-into-room), one slot each, once the room has synced — structure
    // only into slots the room does not hold yet, so we don't re-seed a
    // populated room or clobber a peer's edits (see owner-seed.ts for the two
    // per-slot guards). Recipients pass no `seed` and hydrate from the doc.
    // The seed's phases are mirrored into `collabSeedPhase` (#4446):
    // `collabStatus` says 'connected' long before the room holds the models,
    // and the Share dialog must key off THIS, not that. Every write is
    // guarded on the join still being current, so a Leave landing mid-seed
    // cannot have a stale continuation re-stamp it.
    if (seed) {
      // Loaded lazily so the collab feature stays code-split.
      const { parseIfcxViewerModel } = await import('@/hooks/ingest/viewerModelIngest');
      const outcome = await rt.runOwnerSeed(
        rt.buildOwnerSeedDeps({
          session,
          seed,
          collab: collabMod,
          geomApi,
          serverUrl: collabServerUrl(),
          roomId,
          token,
          roomModels,
          // Rooms carry the file's stored bakes, like reconstruct below (parametric collab is M1c).
          parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false }),
          isCurrent: current,
          onPhase: (phase) => {
            if (current()) set({ collabSeedPhase: phase });
          },
          onProgress: (progress) => {
            if (current()) set({ collabSeedProgress: progress });
          },
        }),
      );
      if (outcome && current()) {
        set({ collabSeedPhase: outcome.phase, collabSeedFailure: outcome.failure });
      }
    } else {
      // Recipient (deep-link join, no local model): reconstruct every model
      // the room holds from the CRDT as IFCX, one viewer model per slot — see
      // room-reconstruct.ts, which owns the whole derivation (snapshot per
      // slot, federation registration, blob hydration, placement sweep) and
      // the live re-reconstruct on peer edits.
      try {
        await session.whenSynced;
        // Loaded lazily so the collab feature stays code-split.
        const { parseIfcxViewerModel } = await import('@/hooks/ingest/viewerModelIngest');
        const blobStore = await rt.createSharedBlobStore(collabMod, collabServerUrl(), token);
        const reconstructor = rt.createRoomReconstructor({
          roomId,
          session,
          collab: collabMod,
          geomApi,
          sweepApi,
          blobStore,
          parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false }),
          get,
          setRoomModels: (models) => {
            // The room's models are named here, from the doc, once the slots
            // are known — the recipient half of the "resolved once" contract
            // in the synchronous prefix above. Guarded like every other
            // post-await write in this function.
            if (current()) set({ collabRoomModels: models });
          },
          notify: (message) => {
            if (current()) set({ collabGeometryNotice: message });
          },
          applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
          reconcile: (modelId, store, entityId, placement) => {
            reconcilePlacementMesh(attempt, get, modelId, store, session.doc, entityId, placement);
          },
        });

        // Initial build (only when we don't already have a local model).
        if (current() && !get().ifcDataStore) {
          await reconstructor.reconstruct();
        }

        // Live updates: re-reconstruct (debounced) whenever a peer edits the doc.
        // The teardown belongs to THIS attempt: a join the user left
        // mid-reconstruct runs it on the spot (its attempt already retired),
        // so its room models never linger and never touch a newer join's (#3016).
        reconstructor.attachLive();
        attempt.onRetire(reconstructor.teardown);
      } catch (err) {
        // A Leave before the room synced disposes the session, so its
        // `whenSynced` rejects here; the join is over, not failed.
        if (!current()) return;
        console.error('[collab] model reconstruction failed:', err);
      }
    }

    // A Leave (or a newer join) landing in any await above retired this
    // attempt: its session is already disposed and everything it registered
    // has been or will be torn down by `onRetire`. Nothing below may wire up a
    // session nothing tracks, or revive one the user explicitly left.
    if (!current()) return;
    // Replay peer edits into the named ROOM model without local undo or echo.
    // Room paths, never activeModelId, select the model because expressIds are
    // model-local. Resolution fails closed until registration; reconstruct then
    // rebuilds from the CRDT.
    const rejectRemoteWrite = (rejected: string) => {
      console.warn('[collab] rejected remote write:', rejected);
      set({ collabGeometryNotice: `A collaborative edit could not be applied: ${rejected}` });
    };
    const { attachRemoteApply } = rt;
    const detachRemoteApply = attachRemoteApply(apis.doc, session, (path) => roomEntityTargetForPath(get(), path), {
      // Consulted by the bridge's single tombstone guard before any write (#5187).
      isLocallyDeleted: (modelId, entityId) => roomMutationViewFor(get(), modelId)?.isDeleted(entityId) ?? false,
      onRejectedWrite: rejectRemoteWrite,
      onEntityCreate: ({ modelId, store }, entityPath, ifcClass, attributes, sourceExpressId) => {
        const view = roomMutationViewFor(get(), modelId);
        if (view && rt.createRemoteOverlayEntity(store, view, entityPath, ifcClass, attributes,
          rejectRemoteWrite, sourceExpressId))
          set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onProperty: (modelId, entityId, pset, prop, value, type, dataType) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.setProperty(entityId, pset, prop, value, type, undefined, false, dataType);
        get().invalidateHistoryForEntity(modelId, entityId); // clear stale history for this entity (#5223)
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onPropertyDelete: (modelId, entityId, pset, prop) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.deleteProperty(entityId, pset, prop);
        get().invalidateHistoryForEntity(modelId, entityId); // #5223, see onProperty
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      // A peer's whole Pset vanished (its last property was deleted, which
      // cascades). Property names are unavailable at this point (see the
      // handler's doc comment in mutation-bridge.ts), so drop the entire set
      // rather than trying to replay per-property deletes.
      onPsetDelete: (modelId, entityId, pset) => {
        const view = roomMutationViewFor(get(), modelId);
        if (!view) return;
        view.deletePropertySet(entityId, pset);
        get().invalidateHistoryForEntity(modelId, entityId); // #5223, see onProperty
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      onAttribute: (modelId, entityId, attrName, value) => {
        const view = roomMutationViewFor(get(), modelId), store = roomStoreFor(get(), modelId);
        if (!view || !store) return;
        const rejected = rt.applyRemoteAttribute(view, store, entityId, attrName, value); // #4931
        if (rejected) return rejectRemoteWrite(rejected);
        get().invalidateHistoryForEntity(modelId, entityId); // covers UPDATE_ATTRIBUTE/POSITIONAL history (#5223)
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      // A peer moved/rotated an entity: reflect it on the local mesh by
      // pushing the incremental renderer-frame delta (no undo, no echo).
      onPlacement: (modelId, entityId, placement) => {
        const store = roomStoreFor(get(), modelId);
        if (!store) return;
        reconcilePlacementMesh(attempt, get, modelId, store, session.doc, entityId, placement);
        get().invalidateHistoryForEntity(modelId, entityId); // clear stale placement history (#5223)
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
      // A peer deleted an entity: hide its mesh (matches the owner's local
      // removeEntity, which hides rather than destroying GPU buffers).
      //
      // Unlike the four handlers above, this one does not go through
      // `roomMutationViewFor`'s own null check, so it needs its own: in the
      // named-but-unregistered window (recipient with `?room=&model=` before
      // the first reconstruct completes) `toGlobalIdFromModels` falls back to
      // the bare expressId for a model it can't find — which can collide with
      // an offset-0 model of the user's OWN. Gating on `roomStoreFor`
      // (non-null only once the model exists) makes this drop the event
      // exactly like its siblings until then.
      onEntityDelete: (modelId, entityId) => {
        const store = roomStoreFor(get(), modelId);
        if (!store) return;
        if (!rt.deleteRemoteOverlayEntity(store, roomMutationViewFor(get(), modelId), entityId)) return;
        const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
        get().hideEntities([globalId]);
        get().invalidateHistoryForEntity(modelId, entityId); // no local history may write onto this tombstone (#5223)
        set((s) => ({ mutationVersion: s.mutationVersion + 1 }));
      },
    });

    const detachSpatial = rt.attachRoomSpatialContextMirror(api, session);
    attempt.onRetire(() => { detachRemoteApply(); detachSpatial(); });

    // Annotation (markup) sync: reflect peers' pins into the local slice, and
    // seed our existing local pins into the room ("share existing + new").
    try {
      attempt.onRetire(rt.attachAnnotationInbound(session, apis.annotation, {
        myId: () => get().collabIdentity.id,
        getLocal: () => get().annotations,
        upsertRemote: (a) => get().upsertRemoteAnnotation(a),
        removeRemote: (id) => get().removeRemoteAnnotation(id),
      }));
      if (get().canCollabComment()) {
        for (const a of get().annotations.values()) {
          if (!a.remote) get().mirrorAnnotationUpsert(a);
        }
      }
    } catch (err) {
      console.error('[collab] annotation sync setup failed:', err);
    }

    set({
      collabSession: session,
      collabStatus: session.status(),
      collabConnecting: false,
      collabSelfToken: token ?? null,
      // Fork point for session-draft publishing: the doc is synced (and
      // seeded, for owners) by the time the session is committed.
      collabDraftBaseline: session.captureDocState(),
      collabPeersSinceBaseline: get().collabPeers.length > 0,
    });
  },

  stopCollab: () => {
    // Retiring the live attempt runs every teardown it registered and disposes
    // its session. A session committed without one (tests seed `collabSession`
    // directly) is still disposed here.
    const attempt = liveCollabAttempt();
    const committed = get().collabSession;
    attempt?.retire();
    if (committed && committed !== attempt?.session) {
      try {
        committed.dispose();
      } catch (err) {
        console.error('[collab] error disposing session:', err);
      }
    }
    set({
      collabSession: null,
      collabStatus: 'disconnected',
      collabRoomId: null,
      collabRoomModels: new Map(),
      collabDraftBaseline: null,
      collabPeersSinceBaseline: false,
      collabRole: null,
      collabPeers: [],
      collabConnecting: false,
      collabSelfToken: null,
      collabLastShareToken: null,
      collabPanelVisible: false,
      collabSeedFailure: null,
      collabSeedPhase: 'none',
      collabSeedProgress: null,
      collabGeometryNotice: null,
    });
  },

  resetCollabDraftBaseline: () => {
    const session = get().collabSession;
    if (session) {
      set({
        collabDraftBaseline: session.captureDocState(),
        collabPeersSinceBaseline: get().collabPeers.length > 0,
      });
    }
  },

  setCollabLastShareToken: (token) => set({ collabLastShareToken: token }),

  consumeCollabGeometryNotice: () => {
    const notice = get().collabGeometryNotice;
    if (notice) set({ collabGeometryNotice: null });
    return notice;
  },

  revokeCollabLink: async () => {
    const shareToken = get().collabLastShareToken;
    const adminToken = get().collabSelfToken;
    if (!shareToken || !adminToken) return false;
    try {
      const { revokeRoomToken } = await import('@/lib/collab/share-link');
      return await revokeRoomToken(shareToken, adminToken);
    } catch (err) {
      console.error('[collab] revoke link failed:', err);
      return false;
    }
  },

  kickPeer: async (clientId) => {
    const roomId = get().collabRoomId;
    const adminToken = get().collabSelfToken;
    if (!roomId || !adminToken) return false;
    try {
      const { kickRoomPeer } = await import('@/lib/collab/share-link');
      return await kickRoomPeer(roomId, clientId, adminToken);
    } catch (err) {
      console.error('[collab] kick peer failed:', err);
      return false;
    }
  },

  canCollabEdit: () => roleCanEdit(get().collabRole),

  canCollabComment: () => roleCanComment(get().collabRole),

  mirrorPropertyEdit: (modelId, entityId, psetName, propName, value, valueType, dataType) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const docApi = liveCollabAttempt()?.apis?.doc;
    const rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    rt.mirrorProperty(docApi, session, store, entityId, psetName, propName, value, valueType, dataType);
  },

  mirrorPropertyDelete: (modelId, entityId, psetName, propName) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const docApi = liveCollabAttempt()?.apis?.doc;
    const rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    rt.mirrorPropertyDelete(docApi, session, store, entityId, psetName, propName);
  },

  mirrorAttributeEdit: (modelId, entityId, attrName, value) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const docApi = liveCollabAttempt()?.apis?.doc;
    const rt = collabSessionRuntime;
    if (!session || !store || !docApi || !rt) return;
    rt.mirrorAttribute(docApi, session, store, entityId, attrName, value);
  },

  mirrorPlacementEdit: (modelId, entityId, deltaIfc, deltaYaw = 0) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    const rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return;
    applyMirroredPlacementEdit({ session, store, attempt, apis, rt, models: get().models, modelId, entityId, deltaIfc, deltaYaw });
  },

  readCollabPlacement: (modelId, entityId) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const apis = liveCollabAttempt()?.apis;
    if (!session || !store || !apis) return null;
    return readRoomEntityPlacement(session, store, apis, entityId);
  },

  collabTranslateEntity: (modelId, entityId, deltaIfc) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    const rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    return applyCollabTranslateEntity({
      session, store, apis, rt, entityId, deltaIfc,
      reconcile: (next) => reconcilePlacementMesh(attempt, get, modelId, store, session.doc, entityId, next),
    });
  },

  collabRotateEntity: (modelId, entityId, deltaYaw) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    const rt = collabSessionRuntime;
    if (!session || !store || !attempt || !apis || !rt || !get().canCollabEdit()) return false;
    return applyCollabRotateEntity({
      session, store, apis, rt, entityId, deltaYaw,
      reconcile: (next) => reconcilePlacementMesh(attempt, get, modelId, store, session.doc, entityId, next),
    });
  },

  mirrorEntityRemove: (modelId, entityId) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const docApi = attempt?.apis?.doc;
    const rt = collabSessionRuntime;
    if (!session || !store || !attempt || !docApi || !rt || !get().canCollabEdit()) return;
    rt.mirrorEntityDelete(docApi, session, store, entityId);
    const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
    attempt.placementAppliedLoc.delete(globalId);
    attempt.placementAppliedYaw.delete(globalId);
  },

  mirrorEntityCreate: (modelId, entityId, ifcType, guid, mesh, initialAttributes, sourceExpressId) => {
    const session = get().collabSession;
    const store = roomStoreFor(get(), modelId);
    const attempt = liveCollabAttempt();
    const apis = attempt?.apis;
    if (!session || !store || !attempt || !apis || !get().canCollabEdit()) return;
    runMirrorEntityCreate({
      session, store, attempt, apis, getRuntime: () => collabSessionRuntime,
      setGeometryNotice: (msg) => set({ collabGeometryNotice: msg }),
      entityId, ifcType, guid, mesh, initialAttributes, sourceExpressId,
    });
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
      models: get().models, modelId, entityId, meshes,
    });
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
