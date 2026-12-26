/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Session bootstrap, owner-seed/recipient-reconstruct wiring, annotation sync,
 * teardown, and admin room actions extracted from `collabSlice.ts`.
 *
 * Keeps only type imports from `@ifc-lite/collab` at module scope so the
 * heavy collab runtime stays code-split until `startCollab` runs.
 */

import type {
  CollabSession,
  PresenceState,
  ProviderKind,
  UserIdentity,
} from '@ifc-lite/collab';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { collabServerUrl } from '@/lib/collab/config';
import {
  applyIdentityPatch,
  persistIdentity,
  type EphemeralIdentity,
} from '@/lib/collab/identity';
import {
  collabAttemptApis,
  liveCollabAttempt,
  type CollabAttempt,
  type CollabAttemptApis,
} from '@/lib/collab/session-attempt';
import type { PlacementSweepApi } from '@/lib/collab/placement-sweep';
import type { ViewerState } from '../index.js';
import type {
  CollabRole,
  CollabSessionRuntime,
  CollabSlice,
} from './collabSlice.types.js';

export type CollabSliceSet = (
  partial:
    | Partial<ViewerState>
    | ((state: ViewerState) => Partial<ViewerState>),
) => void;

export function pickProvider(): ProviderKind {
  // With a server configured we run both local persistence and live sync;
  // without one we stay local-only (still multi-tab via BroadcastChannel).
  return collabServerUrl() ? 'indexeddb+websocket' : 'indexeddb';
}

export function remotePeers(peers: Record<number, PresenceState>, selfClientId: number): PresenceState[] {
  const out: PresenceState[] = [];
  for (const [clientId, state] of Object.entries(peers)) {
    if (Number(clientId) === selfClientId) continue;
    // Annotate with the awareness clientId so admin actions (kick) can target it.
    out.push({ ...state, clientId: Number(clientId) } as PresenceState);
  }
  return out;
}

export function createCollabRestState(): Omit<
  Pick<
    CollabSlice,
    | 'collabSession'
    | 'collabStatus'
    | 'collabRoomId'
    | 'collabRoomModels'
    | 'collabDraftBaseline'
    | 'collabPeersSinceBaseline'
    | 'collabRole'
    | 'collabPeers'
    | 'collabConnecting'
    | 'collabSelfToken'
    | 'collabLastShareToken'
    | 'collabPanelVisible'
    | 'collabSeedFailure'
    | 'collabSeedPhase'
    | 'collabSeedProgress'
    | 'collabGeometryNotice'
  >,
  never
> {
  return {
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
  };
}

export function updateCollabIdentityState(
  set: CollabSliceSet,
  get: () => ViewerState,
  patch: Partial<Pick<EphemeralIdentity, 'name' | 'color'>>,
): void {
  const next = applyIdentityPatch(get().collabIdentity, patch);
  if (!next) return;
  persistIdentity(next);
  set({ collabIdentity: next });
  const session = get().collabSession;
  if (session) {
    const user: UserIdentity = { id: next.id, name: next.name, color: next.color };
    session.presence.setUser(user);
  }
}

export interface BootstrappedCollabSession {
  session: CollabSession;
  collabMod: typeof import('@ifc-lite/collab');
  apis: CollabAttemptApis;
  rt: CollabSessionRuntime;
  sweepApi: PlacementSweepApi;
}

/**
 * Lazy-load `@ifc-lite/collab` and session runtime, create and adopt the
 * session, wire presence/status subscriptions, and bind the blob-store factory.
 * Returns `null` if startup fails or the attempt is retired mid-await.
 */
export async function bootstrapCollabSession(params: {
  attempt: CollabAttempt;
  roomId: string;
  role: CollabRole;
  token?: string;
  user: UserIdentity;
  set: CollabSliceSet;
  onRuntimeLoaded: (rt: CollabSessionRuntime) => void;
}): Promise<BootstrappedCollabSession | null> {
  const { attempt, roomId, role, token, user, set, onRuntimeLoaded } = params;
  const current = () => attempt.live;

  let session: CollabSession;
  let collabMod: typeof import('@ifc-lite/collab');
  let apis: CollabAttemptApis;
  let rt: CollabSessionRuntime;
  try {
    // Lazy-load the collab runtime (code-split).
    const [rawCollab, loadedRuntime] = await Promise.all([
      import('@ifc-lite/collab'),
      import('@/lib/collab/collab-session-runtime'),
      ensureMutationAuthoringRuntime(),
    ]);
    onRuntimeLoaded(loadedRuntime);
    rt = loadedRuntime;
    const collab = rt.bindRoomPropertyApi(rawCollab);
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
    // Roll back synchronous pre-session room fields only while this attempt is still live.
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
    return null;
  }

  // A retired attempt (Leave, or a newer join) disposes the session it just created and stops.
  if (!attempt.adopt(session)) return null;

  const selfClientId = session.clientId;
  session.presence.onUpdate((peers) => {
    const remote = remotePeers(peers, selfClientId);
    set((state) => ({
      collabPeers: remote,
      collabPeersSinceBaseline: state.collabPeersSinceBaseline || remote.length > 0,
    }));
  });
  session.onStatus((status) => set({ collabStatus: status }));
  try {
    session.presence.patch({ role });
  } catch {
    /* swallow-ok: presence may not accept the patch in older runtimes */
  }

  const sweepApi: PlacementSweepApi = {
    iterEntities: (doc) => collabMod.iterEntities(doc),
    getEntityPlacement: (doc, path) => collabMod.getEntityPlacement(doc, path),
    getPlacementBaseline: (doc, path) => collabMod.getPlacementBaseline(doc, path),
    getPlacementPoint: (doc, path) => collabMod.getPlacementPoint(doc, path),
    getPlacementMoveFrame: (doc, path) => collabMod.getPlacementMoveFrame(doc, path),
    placementMoveFrameInvalid: (doc, path) => collabMod.placementMoveFrameInvalid(doc, path),
  };
  attempt.setBlobStoreFactory(() => rt.createSharedBlobStore(collabMod, collabServerUrl(), token));
  return { session, collabMod, apis, rt, sweepApi };
}

export function teardownCollabSession(set: CollabSliceSet, get: () => ViewerState): void {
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
  set(createCollabRestState());
}

export async function revokeCollabRoomLink(get: () => ViewerState): Promise<boolean> {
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
}

export async function kickCollabRoomPeer(get: () => ViewerState, clientId: number): Promise<boolean> {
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
}
