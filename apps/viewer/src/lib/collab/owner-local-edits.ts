/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Record-based local edit ledger for owner-side 3D mesh hydration (#14903).
 *
 * Replaces coordinate sampling with an explicit, caller-typed provenance
 * (`'own' | 'peer' | 'view'`) recorded at the three store geometry/placement
 * actions (`replaceEntityMeshes`, `setPendingMeshTranslations`,
 * `setPendingMeshRotations`). View-only transforms (Exploded lifts, whole-model
 * rotation, federation alignment, RTC rebases, CPU buffer releases) pass
 * `'view'` or never touch these actions, so they can never cause false conflicts.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '@/store/index.js';
import { fromGlobalIdFromModels } from '@/store/globalId.js';

/** Explicit provenance required on store geometry/placement writes. */
export type MeshEditSource = 'own' | 'peer' | 'view';

type Vec3 = readonly [number, number, number];
type LedgerState = Partial<Pick<ViewerState, 'models' | 'mutationViews' | 'undoStacks' | 'mutationMeshTranslations'>>;

interface LocalEditLedger {
  directToken: number;
  directTokenSincePeer: number;
  replaceCauseIds: Set<string>;
  replaceCauseIdsSincePeer: Set<string>;
  knownStackIds: Set<string>;
  lastStackTopId: string;
  peerNonMoveUndoSig: string;
  netMove: [number, number, number];
  netTurn: number;
  peerEpoch: number;
}

interface RoomEditMark {
  directToken: number;
  replaceCausesSig: string;
  nonMoveUndoSig: string;
  moveUndoSig: string;
  netMove: Vec3;
  netTurn: number;
  peerEpoch: number;
  hadPeerConflict: boolean;
  conflictUndoSig: string;
}

const ledgersByStore = new WeakMap<IfcDataStore, Map<number, LocalEditLedger>>();
const roomMarksByStore = new WeakMap<IfcDataStore, Map<string, Map<string, RoomEditMark>>>();
let nextDirectToken = 0;

function ledgerFor(store: IfcDataStore, entityId: number): LocalEditLedger {
  let byEntity = ledgersByStore.get(store);
  if (!byEntity) ledgersByStore.set(store, (byEntity = new Map()));
  let ledger = byEntity.get(entityId);
  if (!ledger) {
    ledger = {
      directToken: 0,
      directTokenSincePeer: 0,
      replaceCauseIds: new Set(),
      replaceCauseIdsSincePeer: new Set(),
      knownStackIds: new Set(),
      lastStackTopId: '',
      peerNonMoveUndoSig: '',
      netMove: [0, 0, 0],
      netTurn: 0,
      peerEpoch: 0,
    };
    byEntity.set(entityId, ledger);
  }
  return ledger;
}

function marksForRoom(store: IfcDataStore, roomId: string): Map<string, RoomEditMark> {
  let byRoom = roomMarksByStore.get(store);
  if (!byRoom) roomMarksByStore.set(store, (byRoom = new Map()));
  let marks = byRoom.get(roomId);
  if (!marks) byRoom.set(roomId, (marks = new Map()));
  return marks;
}

function resolveEntity(
  state: LedgerState,
  modelId: string | undefined,
  globalId: number,
): { modelId: string; store: IfcDataStore; entityId: number } | null {
  const models = state.models;
  if (!models) return null;
  const resolved = fromGlobalIdFromModels(models, globalId, (id) => state.mutationViews?.get(id));
  const resolvedModelId = modelId ?? resolved?.modelId;
  if (!resolvedModelId) return null;
  const store = models.get(resolvedModelId)?.ifcDataStore;
  if (!store) return null;
  const entityId = resolved && resolved.modelId === resolvedModelId ? resolved.expressId : globalId;
  return { modelId: resolvedModelId, store, entityId };
}

/** Whether a mutation on `entityId` itself touches geometry/placement/lifecycle (never plain Name/Description/Tag renames). */
function isShapeOrPlacementMutation(m: { type: string; attributeName?: string }): boolean {
  if (m.type === 'CREATE_ENTITY' || m.type === 'DELETE_ENTITY') return true;
  if (m.type !== 'UPDATE_ATTRIBUTE' && m.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return false;
  const attr = m.attributeName;
  return attr === 'ObjectPlacement' || attr === 'Representation'
    || attr === 'bsi::ifc::prop::ObjectPlacement' || attr === 'bsi::ifc::prop::Representation'
    || attr === '@5' || attr === '@6';
}

/** Never-reused `Mutation.id` signatures on `undoStacks` for `entityId`, split into shape/placement vs move steps. */
function entityUndoSignatures(
  state: LedgerState,
  modelId: string,
  entityId: number,
): { nonMove: string; move: string; stackTopId: string; stackIds: Set<string> } {
  const stack = state.undoStacks?.get(modelId);
  const stackIds = new Set<string>();
  if (!stack || stack.length === 0) return { nonMove: '', move: '', stackTopId: '', stackIds };
  const meshMoves = state.mutationMeshTranslations;
  const nonMoveIds: string[] = [];
  const moveIds: string[] = [];
  for (const m of stack) {
    stackIds.add(m.id);
    const meshMove = meshMoves?.get(m.id);
    const movedMatch = meshMove !== undefined && resolveEntity(state, modelId, meshMove.globalId)?.entityId === entityId;
    if (m.entityId !== entityId && !movedMatch) continue;
    if (meshMove !== undefined) moveIds.push(m.id);
    else if (isShapeOrPlacementMutation(m)) nonMoveIds.push(m.id);
  }
  return { nonMove: nonMoveIds.join(','), move: moveIds.join(','), stackTopId: stack[stack.length - 1].id, stackIds };
}

function activeReplaceCausesSig(causeIds: ReadonlySet<string>, stackIds: ReadonlySet<string>): string {
  if (causeIds.size === 0 || stackIds.size === 0) return '';
  const active: string[] = [];
  for (const id of causeIds) if (stackIds.has(id)) active.push(id);
  return active.join(',');
}

/** Hosted openings and filling windows/doors carried along when a host moves or turns. */
function carriedElementsOf(store: IfcDataStore, entityId: number): number[] {
  const rels = store.relationships;
  if (!rels?.getRelated) return [];
  const openings = rels.getRelated(entityId, RelationshipType.VoidsElement, 'forward');
  if (openings.length === 0) return [];
  const carried = new Set<number>();
  for (const openingId of openings) {
    carried.add(openingId);
    for (const fillingId of rels.getRelated(openingId, RelationshipType.FillsElement, 'forward')) carried.add(fillingId);
  }
  return [...carried];
}

function resetPeerEpoch(ledger: LocalEditLedger, nonMoveUndoSig: string, stackTopId: string, stackIds: ReadonlySet<string>): void {
  ledger.peerEpoch++;
  ledger.directTokenSincePeer = 0;
  ledger.replaceCauseIdsSincePeer.clear();
  ledger.peerNonMoveUndoSig = nonMoveUndoSig;
  ledger.netMove = [0, 0, 0];
  ledger.netTurn = 0;
  ledger.lastStackTopId = stackTopId;
  for (const id of stackIds) ledger.knownStackIds.add(id);
}

/** Record an explicit `'own' | 'peer' | 'view'` mesh replacement from `dataSlice.replaceEntityMeshes`. */
export function recordMeshReplaceEdit(
  state: LedgerState,
  modelId: string,
  globalIds: Iterable<number>,
  source: MeshEditSource,
  causeId?: string,
): void {
  if (source === 'view') return;
  for (const globalId of globalIds) {
    const target = resolveEntity(state, modelId, globalId);
    if (!target) continue;
    const ledger = ledgerFor(target.store, target.entityId);
    const { nonMove, stackTopId, stackIds } = entityUndoSignatures(state, target.modelId, target.entityId);
    if (source === 'peer') {
      resetPeerEpoch(ledger, nonMove, stackTopId, stackIds);
      continue;
    }
    if (causeId !== undefined) {
      // Explicit cause captured synchronously when the remesh was requested (empty/known id = Undo/Redo replay).
      if (causeId && !ledger.knownStackIds.has(causeId)) {
        ledger.replaceCauseIds.add(causeId);
        ledger.replaceCauseIdsSincePeer.add(causeId);
      }
      if (causeId) ledger.knownStackIds.add(causeId);
    } else if (stackTopId && !ledger.knownStackIds.has(stackTopId)) {
      ledger.replaceCauseIds.add(stackTopId);
      ledger.replaceCauseIdsSincePeer.add(stackTopId);
    } else if (stackTopId === ledger.lastStackTopId) {
      ledger.directToken = ++nextDirectToken;
      ledger.directTokenSincePeer = ledger.directToken;
    }
    for (const id of stackIds) ledger.knownStackIds.add(id);
    ledger.lastStackTopId = stackTopId;
  }
}

/** Record an explicit `'own' | 'peer' | 'view'` translation (and carried hosted openings/windows/doors). */
export function recordMeshMoveEdit(
  state: LedgerState,
  modelId: string | undefined,
  globalIds: Iterable<number>,
  move: Vec3,
  source: MeshEditSource,
): void {
  if (source === 'view') return;
  if (source === 'own' && Math.hypot(move[0], move[1], move[2]) < 1e-9) return;
  for (const globalId of globalIds) {
    const target = resolveEntity(state, modelId, globalId);
    if (!target) continue;
    for (const id of [target.entityId, ...carriedElementsOf(target.store, target.entityId)]) {
      const ledger = ledgerFor(target.store, id);
      if (source === 'peer') {
        const { nonMove, stackTopId, stackIds } = entityUndoSignatures(state, target.modelId, id);
        resetPeerEpoch(ledger, nonMove, stackTopId, stackIds);
      } else {
        ledger.netMove = [ledger.netMove[0] + move[0], ledger.netMove[1] + move[1], ledger.netMove[2] + move[2]];
      }
    }
  }
}

/** Record an explicit `'own' | 'peer' | 'view'` rotation (and carried hosted openings/windows/doors). */
export function recordMeshTurnEdit(
  state: LedgerState,
  updates: ReadonlyMap<number, { angle: number }>,
  source: MeshEditSource,
): void {
  if (source === 'view') return;
  for (const [globalId, { angle }] of updates) {
    if (source === 'own' && Math.abs(angle) < 1e-9) continue;
    const target = resolveEntity(state, undefined, globalId);
    if (!target) continue;
    for (const id of [target.entityId, ...carriedElementsOf(target.store, target.entityId)]) {
      const ledger = ledgerFor(target.store, id);
      if (source === 'peer') {
        const { nonMove, stackTopId, stackIds } = entityUndoSignatures(state, target.modelId, id);
        resetPeerEpoch(ledger, nonMove, stackTopId, stackIds);
      } else {
        ledger.netTurn += angle;
      }
    }
  }
}

/** Capture the ledger state last synced with `roomId` for `entityPath`. Pass `afterPeerApply` after peer Undo invalidation. */
export function captureRoomEditMark(
  state: LedgerState,
  store: IfcDataStore,
  roomId: string,
  modelId: string,
  entityPath: string,
  entityId: number,
  afterPeerApply = false,
): void {
  const ledger = ledgerFor(store, entityId);
  const { nonMove, move, stackTopId, stackIds } = entityUndoSignatures(state, modelId, entityId);
  for (const id of stackIds) ledger.knownStackIds.add(id);
  ledger.lastStackTopId = stackTopId;
  if (afterPeerApply) ledger.peerNonMoveUndoSig = nonMove;
  const replaceCausesSig = activeReplaceCausesSig(ledger.replaceCauseIds, stackIds);
  marksForRoom(store, roomId).set(entityPath, {
    directToken: ledger.directToken,
    replaceCausesSig,
    nonMoveUndoSig: nonMove,
    moveUndoSig: move,
    netMove: [ledger.netMove[0], ledger.netMove[1], ledger.netMove[2]],
    netTurn: ledger.netTurn,
    peerEpoch: ledger.peerEpoch,
    hadPeerConflict: false,
    conflictUndoSig: `${replaceCausesSig}|${nonMove}|${move}`,
  });
}

/** Remove the room sync mark when an entity is deleted from the room live. */
export function deleteRoomEditMark(store: IfcDataStore, roomId: string, entityPath: string): void {
  roomMarksByStore.get(store)?.get(roomId)?.delete(entityPath);
}

/** Mark an entity as having suffered an away peer conflict against `roomId` (blocks manual net-zero move clearing). */
export function noteRoomPeerConflict(
  state: LedgerState,
  store: IfcDataStore,
  roomId: string,
  modelId: string,
  entityPath: string,
  entityId: number,
): void {
  const mark = roomMarksByStore.get(store)?.get(roomId)?.get(entityPath);
  if (!mark) return;
  const ledger = ledgerFor(store, entityId);
  const { nonMove, move, stackIds } = entityUndoSignatures(state, modelId, entityId);
  mark.hadPeerConflict = true;
  mark.conflictUndoSig = `${activeReplaceCausesSig(ledger.replaceCauseIds, stackIds)}|${nonMove}|${move}`;
}

/** Whether the entity has an own shape/representation edit that was never confirmed in `roomId` by `noteLocalGeometryWrite`. */
export function hasUnuploadedShapeEdit(
  state: LedgerState,
  store: IfcDataStore,
  roomId: string,
  modelId: string,
  entityPath: string,
  entityId: number,
): boolean {
  const ledger = ledgersByStore.get(store)?.get(entityId);
  const { nonMove, stackIds } = entityUndoSignatures(state, modelId, entityId);
  const mark = roomMarksByStore.get(store)?.get(roomId)?.get(entityPath);
  if (!mark) {
    if (!ledger) return nonMove.length > 0;
    return nonMove.length > 0 || ledger.directToken > 0 || activeReplaceCausesSig(ledger.replaceCauseIds, stackIds).length > 0;
  }
  if (!ledger) return nonMove !== mark.nonMoveUndoSig;
  if (ledger.peerEpoch !== mark.peerEpoch) {
    return ledger.directTokenSincePeer > 0
      || activeReplaceCausesSig(ledger.replaceCauseIdsSincePeer, stackIds).length > 0
      || nonMove !== ledger.peerNonMoveUndoSig;
  }
  return ledger.directToken !== mark.directToken
    || activeReplaceCausesSig(ledger.replaceCauseIds, stackIds) !== mark.replaceCausesSig
    || nonMove !== mark.nonMoveUndoSig;
}

/** Whether the owner has an un-reverted own edit on `(store, entityId)` relative to `roomId`. */
export function hasOwnEditForRoom(
  state: LedgerState,
  store: IfcDataStore,
  roomId: string,
  modelId: string,
  entityPath: string,
  entityId: number,
): boolean {
  const ledger = ledgersByStore.get(store)?.get(entityId);
  const { nonMove, move, stackIds } = entityUndoSignatures(state, modelId, entityId);
  const mark = roomMarksByStore.get(store)?.get(roomId)?.get(entityPath);

  if (!mark) {
    if (!ledger) return nonMove.length > 0 || move.length > 0;
    return nonMove.length > 0
      || ledger.directToken > 0
      || activeReplaceCausesSig(ledger.replaceCauseIds, stackIds).length > 0
      || Math.hypot(ledger.netMove[0], ledger.netMove[1], ledger.netMove[2]) > 1e-6
      || Math.abs(ledger.netTurn) > 1e-6;
  }

  if (!ledger) return nonMove !== mark.nonMoveUndoSig;

  if (ledger.peerEpoch !== mark.peerEpoch) {
    return ledger.directTokenSincePeer > 0
      || activeReplaceCausesSig(ledger.replaceCauseIdsSincePeer, stackIds).length > 0
      || nonMove !== ledger.peerNonMoveUndoSig
      || Math.hypot(ledger.netMove[0], ledger.netMove[1], ledger.netMove[2]) > 1e-6
      || Math.abs(ledger.netTurn) > 1e-6;
  }

  const curReplaceCauses = activeReplaceCausesSig(ledger.replaceCauseIds, stackIds);
  if (ledger.directToken !== mark.directToken) return true;
  if (curReplaceCauses !== mark.replaceCausesSig) return true;
  if (nonMove !== mark.nonMoveUndoSig) return true;

  const curCombined = `${curReplaceCauses}|${nonMove}|${move}`;
  const markCombined = `${mark.replaceCausesSig}|${mark.nonMoveUndoSig}|${mark.moveUndoSig}`;
  if (mark.hadPeerConflict && mark.conflictUndoSig !== markCombined && curCombined === markCombined) {
    const moveZero = Math.hypot(
      ledger.netMove[0] - mark.netMove[0],
      ledger.netMove[1] - mark.netMove[1],
      ledger.netMove[2] - mark.netMove[2],
    ) <= 1e-6;
    if (moveZero && Math.abs(ledger.netTurn - mark.netTurn) <= 1e-6) {
      mark.hadPeerConflict = false;
      return false;
    }
  }

  if (mark.hadPeerConflict) return true;

  return Math.hypot(
    ledger.netMove[0] - mark.netMove[0],
    ledger.netMove[1] - mark.netMove[1],
    ledger.netMove[2] - mark.netMove[2],
  ) > 1e-6 || Math.abs(ledger.netTurn - mark.netTurn) > 1e-6;
}
