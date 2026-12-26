/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-room edit marks and history-invalidation reconciliation for the
 * record-based owner-side 3D edit ledger (`owner-local-edits.ts`, #14903).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths';
import {
  activeReplaceCausesSig,
  carriedElementsOf,
  entityUndoSignatures,
  ledgerFor,
  ledgersByStore,
  nextDirectTokenId,
  type LedgerState,
  type Vec3,
} from './owner-local-edits';

interface RoomEditMark {
  entityId: number;
  directToken: number;
  replaceCausesSig: string;
  nonMoveUndoSig: string;
  moveUndoSig: string;
  netMove: Vec3;
  netTurn: number;
  ownMoveSeq: number;
  ownTurnSeq: number;
  peerEpoch: number;
  hadPeerConflict: boolean;
  conflictUndoSig: string;
}

const roomMarksByStore = new WeakMap<IfcDataStore, Map<string, Map<string, RoomEditMark>>>();

function marksForRoom(store: IfcDataStore, roomId: string): Map<string, RoomEditMark> {
  let byRoom = roomMarksByStore.get(store);
  if (!byRoom) roomMarksByStore.set(store, (byRoom = new Map()));
  let marks = byRoom.get(roomId);
  if (!marks) byRoom.set(roomId, (marks = new Map()));
  return marks;
}

function stripDroppedSig(sig: string, dropped: ReadonlySet<string>): string {
  if (!sig || dropped.size === 0) return sig;
  const kept = sig.split(',').filter((id) => id && !dropped.has(id));
  return kept.join(',');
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
  const { nonMove, move, stackTopId, stackIds, through } = entityUndoSignatures(state, modelId, entityId);
  ledger.seenThrough = Math.max(ledger.seenThrough, through);
  ledger.lastStackTopId = stackTopId;
  if (afterPeerApply) ledger.peerNonMoveUndoSig = nonMove;
  const replaceCausesSig = activeReplaceCausesSig(ledger.replaceCauseIds, stackIds);
  marksForRoom(store, roomId).set(entityPath, {
    entityId,
    directToken: ledger.directToken,
    replaceCausesSig,
    nonMoveUndoSig: nonMove,
    moveUndoSig: move,
    netMove: [ledger.netMove[0], ledger.netMove[1], ledger.netMove[2]],
    netTurn: ledger.netTurn,
    ownMoveSeq: ledger.ownMoveSeq,
    ownTurnSeq: ledger.ownTurnSeq,
    peerEpoch: ledger.peerEpoch,
    hadPeerConflict: false,
    conflictUndoSig: `${replaceCausesSig}|${nonMove}|${move}`,
  });
}

/** Advance ONLY the placement portion of a room mark by the exact delta just sent (preserving any earlier unsent offline move or shape). */
export function noteSentRoomPlacement(
  state: LedgerState,
  store: IfcDataStore,
  roomId: string,
  modelId: string,
  entityPath: string,
  entityId: number,
  sentMove: Vec3,
  sentYaw = 0,
): void {
  const marks = roomMarksByStore.get(store)?.get(roomId);
  if (!marks) return;
  const updateOne = (path: string, id: number): void => {
    const mark = marks.get(path);
    if (!mark) return;
    const ledger = ledgerFor(store, id);
    const { nonMove, move, stackIds, through } = entityUndoSignatures(state, modelId, id);
    ledger.seenThrough = Math.max(ledger.seenThrough, through);
    if (ledger.peerEpoch !== mark.peerEpoch) {
      if (ledger.directTokenSincePeer !== 0
        || activeReplaceCausesSig(ledger.replaceCauseIdsSincePeer, stackIds).length > 0
        || nonMove !== ledger.peerNonMoveUndoSig) {
        return;
      }
      mark.peerEpoch = ledger.peerEpoch;
      mark.directToken = ledger.directToken;
      mark.replaceCausesSig = activeReplaceCausesSig(ledger.replaceCauseIds, stackIds);
      mark.nonMoveUndoSig = nonMove;
      mark.netMove = ledger.ownMoveSeq !== mark.ownMoveSeq ? [sentMove[0], sentMove[1], sentMove[2]] : [0, 0, 0];
      mark.netTurn = ledger.ownTurnSeq !== mark.ownTurnSeq ? sentYaw : 0;
    } else {
      if (ledger.ownMoveSeq !== mark.ownMoveSeq) {
        mark.netMove = [mark.netMove[0] + sentMove[0], mark.netMove[1] + sentMove[1], mark.netMove[2] + sentMove[2]];
      }
      if (ledger.ownTurnSeq !== mark.ownTurnSeq) mark.netTurn += sentYaw;
    }
    mark.ownMoveSeq = ledger.ownMoveSeq;
    mark.ownTurnSeq = ledger.ownTurnSeq;
    const moveSynced = Math.hypot(
      ledger.netMove[0] - mark.netMove[0],
      ledger.netMove[1] - mark.netMove[1],
      ledger.netMove[2] - mark.netMove[2],
    ) <= 1e-6 && Math.abs(ledger.netTurn - mark.netTurn) <= 1e-6;
    if (moveSynced) mark.moveUndoSig = move;
  };
  updateOne(entityPath, entityId);
  for (const carriedId of carriedElementsOf(store, entityId)) {
    const carriedPath = pathForEntity(store, carriedId);
    if (carriedPath) updateOne(carriedPath, carriedId);
  }
}

/**
 * Reconcile ledgers and room marks when `invalidateHistoryForEntity` prunes Undo entries without changing geometry.
 * Sent shape edits remain clean; unsent shape edits whose Undo ids were pruned are promoted to `directToken` so they stay protected.
 */
export function noteHistoryInvalidatedForStore(store: IfcDataStore, droppedIds: Iterable<string>): void {
  const dropped = new Set(droppedIds);
  if (dropped.size === 0) return;
  const byRoom = roomMarksByStore.get(store);
  const byEntity = ledgersByStore.get(store);
  if (byEntity) {
    for (const [entityId, ledger] of byEntity) {
      const droppedCauses: string[] = [];
      let droppedSincePeer = false;
      for (const id of dropped) {
        if (ledger.replaceCauseIds.has(id)) droppedCauses.push(id);
        if (ledger.replaceCauseIdsSincePeer.has(id)) droppedSincePeer = true;
      }
      if (droppedCauses.length > 0) {
        const token = nextDirectTokenId();
        ledger.directToken = token;
        if (droppedSincePeer) ledger.directTokenSincePeer = token;
        if (byRoom) {
          for (const marks of byRoom.values()) {
            for (const mark of marks.values()) {
              if (mark.entityId !== entityId) continue;
              const markCauses = new Set(mark.replaceCausesSig ? mark.replaceCausesSig.split(',') : []);
              if (droppedCauses.every((id) => markCauses.has(id))) mark.directToken = token;
            }
          }
        }
        for (const id of droppedCauses) {
          ledger.replaceCauseIds.delete(id);
          ledger.replaceCauseIdsSincePeer.delete(id);
        }
      }
      ledger.peerNonMoveUndoSig = stripDroppedSig(ledger.peerNonMoveUndoSig, dropped);
    }
  }
  if (byRoom) {
    for (const marks of byRoom.values()) {
      for (const mark of marks.values()) {
        mark.replaceCausesSig = stripDroppedSig(mark.replaceCausesSig, dropped);
        mark.nonMoveUndoSig = stripDroppedSig(mark.nonMoveUndoSig, dropped);
        mark.moveUndoSig = stripDroppedSig(mark.moveUndoSig, dropped);
        mark.conflictUndoSig = `${mark.replaceCausesSig}|${mark.nonMoveUndoSig}|${mark.moveUndoSig}`;
      }
    }
  }
}

/** Remove the room sync mark when an entity is deleted from the room live. */
export function deleteRoomEditMark(store: IfcDataStore, roomId: string, entityPath: string): void {
  roomMarksByStore.get(store)?.get(roomId)?.delete(entityPath);
}

/** Mark an entity as having suffered a peer conflict against `roomId` (blocks manual net-zero move clearing). */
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
  const moved = Math.hypot(
    ledger.netMove[0] - mark.netMove[0],
    ledger.netMove[1] - mark.netMove[1],
    ledger.netMove[2] - mark.netMove[2],
  ) > 1e-6;
  const turned = Math.abs(ledger.netTurn - mark.netTurn) > 1e-6;
  return moved || turned;
}
