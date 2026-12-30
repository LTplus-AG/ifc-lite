/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collaboration slice types extracted from `collabSlice.ts`.
 *
 * Keeps only type imports from `@ifc-lite/collab` so the collab runtime
 * stays code-split out of the main bundle.
 */

import type {
  CollabSession,
  LocalPlacement,
  ModelSlotRef,
  PresenceState,
  WebSocketStatus,
} from '@ifc-lite/collab';
import type { PropertyValueType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import type { EphemeralIdentity } from '@/lib/collab/identity';
import type { CollabSeedInput } from '@/lib/collab/owner-seed';
import type { CollabSeedPhase, CollabSeedProgress } from '@/lib/collab/seed-phase';
import type { BakedFilePlacement } from '@/lib/collab/session-attempt';
import type { Annotation } from '@/store/slices/annotationsSlice';

export type CollabSessionRuntime = typeof import('@/lib/collab/collab-session-runtime');

/**
 * Access roles, mirrored from `@ifc-lite/collab-server`'s `Role`. Kept as a
 * local type so the viewer doesn't depend on the server package. The role is
 * authoritative on the server (token-derived); the client value only gates
 * UI affordances.
 */
export type CollabRole = 'viewer' | 'commenter' | 'editor' | 'admin';

export type CollabStatus = 'disconnected' | WebSocketStatus | 'memory' | 'indexeddb';

export interface StartCollabOptions {
  /** Room to join. Owner-minted random id, or the `?room=` deep-link value. */
  roomId: string;
  /** Role this client believes it has (server re-checks via the token). */
  role: CollabRole;
  /** Bearer room token forwarded to the collab-server (plan §3.1). */
  token?: string;
  /**
   * Owner-only: the models to seed (plan §4.6 seed-into-room), one room slot
   * each, in this order. Applied only to slots the room does not hold yet, so
   * a recipient joining a populated room hydrates from the doc instead of
   * re-seeding. Recipients (deep-link join) omit this. The room's slots are
   * recorded from this list synchronously, before any await — which is why
   * it is a value, not a thunk.
   */
  seed?: CollabSeedInput;
}

export type { CollabSeedInput, CollabSeedModel } from '@/lib/collab/owner-seed';

export interface CollabSlice {
  // ── State ────────────────────────────────────────────────────────────────
  /** The live session, or `null` when not in a shared room. */
  collabSession: CollabSession | null;
  /** Connection/persistence status surfaced for the toolbar indicator. */
  collabStatus: CollabStatus;
  /** Current room id, or `null`. */
  collabRoomId: string | null;
  /**
   * The models this room's edits belong to — viewer model id → room slot —
   * fixed for the session: the models the owner seeded (the share scope), or
   * the recipient's reconstructed `room:<roomId>:<slotId>` models, one per
   * slot (#4444). Empty off a session (and for an owner who pressed Share
   * with nothing to seed).
   *
   * Both edit directions used to resolve the room's model as "whatever is
   * active", which is wrong the moment the user loads a second file:
   * `upsertModel` does not switch focus (modelSlice.ts). See
   * `@/lib/collab/room-model-target`, which is the only thing allowed to
   * answer this question, so the two directions cannot disagree again.
   *
   * KNOWN GAP — this goes stale if a room model is removed mid-session.
   * `removeModel` (modelSlice.ts) purges every other dangling reference to a
   * removed model (mutation views, undo stacks, source tags, clash focus, IDS
   * report, selection, activeStorey) but not this one. The session then fails
   * CLOSED and silently for that model: `roomStoreFor` finds no model for the
   * id, so its inbound peer events are all dropped and every outbound mirror
   * is dead, while RoomPanel still shows the room as live. Unrecoverable
   * without a rejoin.
   *
   * Do NOT "fix" this by dropping the entry on removal. `isRoomModel` falls
   * back to `activeModelId` only OFF a session — that fallback exists for the
   * no-session case — so a live session with an emptied map fails closed,
   * which is strictly better than retargeting to whatever the user has
   * selected, the corruption this whole module exists to prevent. A real fix
   * has to decide what removing a shared model MEANS (end the session? refuse
   * the removal?), which is a product question, so it is recorded here rather
   * than guessed at.
   */
  collabRoomModels: ReadonlyMap<string, ModelSlotRef>;
  /** This client's resolved role (UI gating only). */
  collabRole: CollabRole | null;
  /** Local ephemeral identity (handle + color). */
  collabIdentity: EphemeralIdentity;
  /** Remote peers currently present (excludes self). */
  collabPeers: PresenceState[];
  /**
   * Full-doc fork point for session-draft publishing (#1717): captured
   * once the session is synced/seeded, re-captured after each publish so
   * the next layer carries only new edits.
   */
  collabDraftBaseline: Uint8Array | null;
  /**
   * True when peers were present at ANY point since the draft baseline —
   * a peer who edited and left must still stamp the published layer
   * `author.kind: hybrid`; sampling live presence at publish time would
   * misattribute their edits.
   */
  collabPeersSinceBaseline: boolean;
  /** True while a session is being established. */
  collabConnecting: boolean;
  /** The room token this client joined with (admin for the owner). For minting + revoking links. */
  collabSelfToken: string | null;
  /** The most recently minted share link's token, so an admin can revoke it. */
  collabLastShareToken: string | null;
  /** Room workspace-panel visibility (single-tenant sidebar slot, see registry). */
  collabPanelVisible: boolean;
  /**
   * Why this room's geometry seed did not fully land, or null when it did (or
   * when the model legitimately had no geometry to seed). Sticky for the life
   * of the session so the Share dialog cannot hand out a link to a room it
   * knows is missing its geometry and still call that success.
   */
  collabSeedFailure: string | null;
  /**
   * Where the owner's initial seed-into-room stands (#4446). A connected
   * websocket is NOT a seeded room: `collabStatus` reads 'connected' while
   * structure and geometry are still uploading, and `collabRoomId` is set
   * before either begins. The Share dialog holds the invite back until this
   * settles; RoomPanel says "uploading" rather than "live". `'none'` off a
   * session and for recipients, who never seed. Reset by `stopCollab`.
   */
  collabSeedPhase: CollabSeedPhase;
  /** Geometry blob uploads so far while `collabSeedPhase === 'geometry'`, else `null`. */
  collabSeedProgress: CollabSeedProgress | null;
  /**
   * One-shot message for the toast channel: a joined room that hydrated with
   * entities but no meshes, or a local edit whose mesh never reached the room.
   * Consumed (and cleared) by the layout, so the store stays free of UI
   * imports (slices set state, components toast).
   */
  collabGeometryNotice: string | null;

  // ── Actions ──────────────────────────────────────────────────────────────
  setCollabPanelVisible: (visible: boolean) => void;
  /** Rename / recolor the local identity and persist it. */
  setCollabIdentity: (patch: Partial<Pick<EphemeralIdentity, 'name' | 'color'>>) => void;
  /** Join (or create) a collaborative room. Idempotent: stops any prior session. */
  startCollab: (opts: StartCollabOptions) => Promise<void>;
  /** Leave the current room and tear everything down. */
  stopCollab: () => void;
  /** Re-capture the session-draft fork point (after a publish). */
  resetCollabDraftBaseline: () => void;
  /** Record the latest minted share link token (for later revocation). */
  setCollabLastShareToken: (token: string | null) => void;
  /** Take the pending geometry notice, clearing it (one delivery per message). */
  consumeCollabGeometryNotice: () => string | null;
  /** Admin: invalidate the most recently minted share link. Returns success. */
  revokeCollabLink: () => Promise<boolean>;
  /** Admin: force-disconnect a peer by awareness clientId. Returns success. */
  kickPeer: (clientId: number) => Promise<boolean>;
  /** Whether this client may write the model (editor/admin). */
  canCollabEdit: () => boolean;
  /** Whether this client may write comments (commenter/editor/admin). */
  canCollabComment: () => boolean;

  // ── Mutation mirror (plan §7.5) — called by mutationSlice after a local
  //    edit. No-ops without an active session. ───────────────────────────────
  //
  //    EVERY action below takes the edited `modelId` as its first argument and
  //    gates itself on `roomStoreFor(get(), modelId)`, which returns the room's
  //    store only when that model IS the room's. The gate lives in the callee,
  //    never at the call site: a caller that resolves the room's store for an
  //    edit on another model writes a real path of the SHARED model — see
  //    `roomStoreFor`'s doc comment and `room-model-gate.test.ts`. Taking the
  //    `modelId` is what makes forgetting impossible; a new action that omits
  //    it is rejected by `scripts/check-collab-room-model-target.mjs`.
  mirrorPropertyEdit: (
    modelId: string,
    entityId: number,
    psetName: string,
    propName: string,
    value: unknown,
    valueType: PropertyValueType,
    dataType?: string,
  ) => boolean | void;
  mirrorPropertyDelete: (
    modelId: string,
    entityId: number,
    psetName: string,
    propName: string,
  ) => boolean | void;
  /** Give the room this property set as the model has it now: made, removed, or changed back by an undo. */
  mirrorPropertySet: (
    modelId: string, entityId: number, psetName: string,
    restoredTypes?: ReadonlyMap<string, { type: PropertyValueType; dataType?: string }>,
  ) => void;
  mirrorAttributeEdit: (modelId: string, entityId: number, attrName: string, value: unknown) => boolean | void;
  /**
   * Mirror a geometry move/rotate to the CRDT after a local STEP edit. Composes
   * the IFC-frame translation `deltaIfc` and yaw `deltaYaw` (radians, about Z)
   * onto the entity's current `usd::xformop` (= baseline ∘ cumulative), and
   * records the resulting baked offset so a later *remote* edit computes the
   * right incremental translation rather than re-applying our move (the local
   * mesh was already moved by the STEP edit path). Returns true when the room took it.
   */
  mirrorPlacementEdit: (
    modelId: string,
    entityId: number,
    deltaIfc: [number, number, number],
    deltaYaw?: number,
  ) => boolean | void;
  /**
   * Read an entity's current local placement from the CRDT (`usd::xformop`),
   * for stores with no STEP placement chain (a recipient's reconstructed IFCX
   * model). Returns null outside a session or when the entity has no placement.
   *
   * Also the "is this entity movable?" gate, via `readEntityPosition` —
   * so `modelId` is load-bearing twice over: without it the edit card opens on a
   * PRIVATE model's entities (the room's dense `idToPath` resolves any id), and
   * using it runs the corruption.
   */
  readCollabPlacement: (modelId: string, entityId: number) => LocalPlacement | null;
  /**
   * Collab-native MOVE for a store with no STEP chain (recipient): composes
   * `deltaIfc` onto the entity's current placement, writes `usd::xformop`,
   * mirrors to peers, and moves the local mesh. Returns true when applied.
   * With `to`, writes exactly that placement instead, its axes included (#14874).
   */
  collabTranslateEntity: (
    modelId: string,
    entityId: number,
    deltaIfc: [number, number, number],
    to?: LocalPlacement,
  ) => boolean;
  /**
   * Collab-native ROTATE (yaw about Z) for a store with no STEP chain. Composes
   * the yaw onto `usd::xformop`, mirrors to peers, and live-rotates the local
   * mesh about its bbox centre. Returns true when applied.
   */
  collabRotateEntity: (modelId: string, entityId: number, deltaYaw: number) => boolean;
  /**
   * Mirror an entity deletion (tombstone) to the CRDT so peers remove it.
   * Called by mutationSlice after a local removeEntity. No-op without a session
   * or edit rights.
   */
  mirrorEntityRemove: (modelId: string, entityId: number) => void;
  /** Give the room back an element whose deletion here is undone, as it was. False when it was not deleted in this room. */
  mirrorEntityRestore: (modelId: string, entityId: number, meshes?: readonly MeshData[]) => boolean;
  /**
   * Mirror a local element creation (addElement) to the room: creates the
   * entity node + records an identity placement baseline (the mesh blob is
   * baked at the element's world position), and pushes the new mesh as a room
   * blob so peers hydrate + render it. `ifcType` is the builder's STEP-upper
   * type (e.g. 'IFCWALL'); `guid` is the new entity's IFC GlobalId (used to key
   * its room path, since overlay entities aren't in the store's GUID maps);
   * `mesh` is the renderer-frame mesh (or null). No-op without a session/rights.
   */
  mirrorEntityCreate: (
    modelId: string,
    entityId: number,
    ifcType: string,
    guid: string | null,
    mesh: MeshData | null, initialAttributes?: Record<string, unknown>, sourceExpressId?: number,
    host?: import('@/lib/collab/room-hosted').WallDependency,
  ) => void;
  /**
   * Mirror a geometry change by replacing the entity's room geometry with its
   * freshly-tessellated meshes (a re-meshed element can have several, one per
   * material layer, #6232), baked at the entity's current world position so
   * they carry the new shape + placement. Resets the entity's placement
   * baseline to identity for the new blob. No-op without a session, edit
   * rights or meshes.
   */
  mirrorEntityGeometry: (modelId: string, entityId: number, meshes: readonly MeshData[], bakedPlacement?: BakedFilePlacement | 'room-baseline') => void;
  // ── Annotation mirror (collab markup) — called by annotationsSlice after a
  //    local create/edit/delete. No-ops without a session or comment permission.
  mirrorAnnotationUpsert: (annotation: Annotation) => void;
  mirrorAnnotationDelete: (id: string) => void;
}
