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

export {
  captureRoomEditMark,
  deleteRoomEditMark,
  hasOwnEditForRoom,
  hasUnuploadedShapeEdit,
  noteHistoryInvalidatedForStore,
  noteRoomPeerConflict,
  noteSentRoomPlacement,
} from './owner-local-edit-marks';

/** Explicit provenance required on store geometry/placement writes. */
export type MeshEditSource = 'own' | 'peer' | 'view';

export type Vec3 = readonly [number, number, number];
export type LedgerState = Partial<Pick<ViewerState, 'models' | 'mutationViews' | 'undoStacks' | 'mutationMeshTranslations'>>;

export interface LocalEditLedger {
  directToken: number;
  directTokenSincePeer: number;
  replaceCauseIds: Set<string>;
  replaceCauseIdsSincePeer: Set<string>;
  knownStackIds: Set<string>;
  lastStackTopId: string;
  peerNonMoveUndoSig: string;
  netMove: [number, number, number];
  netTurn: number;
  ownMoveSeq: number;
  ownTurnSeq: number;
  peerEpoch: number;
}

export const ledgersByStore = new WeakMap<IfcDataStore, Map<number, LocalEditLedger>>();
let nextDirectToken = 0;

export function nextDirectTokenId(): number {
  return ++nextDirectToken;
}

export function ledgerFor(store: IfcDataStore, entityId: number): LocalEditLedger {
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
      ownMoveSeq: 0,
      ownTurnSeq: 0,
      peerEpoch: 0,
    };
    byEntity.set(entityId, ledger);
  }
  return ledger;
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
export function entityUndoSignatures(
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

export function activeReplaceCausesSig(causeIds: ReadonlySet<string>, stackIds: ReadonlySet<string>): string {
  if (causeIds.size === 0 || stackIds.size === 0) return '';
  const active: string[] = [];
  for (const id of causeIds) if (stackIds.has(id)) active.push(id);
  return active.join(',');
}

/** Hosted openings and filling windows/doors carried along when a host moves or turns. */
export function carriedElementsOf(store: IfcDataStore, entityId: number): number[] {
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
    } else {
      const isMoveTop = Boolean(stackTopId && state.mutationMeshTranslations?.has(stackTopId));
      if (!isMoveTop && stackTopId && !ledger.knownStackIds.has(stackTopId)) {
        ledger.replaceCauseIds.add(stackTopId);
        ledger.replaceCauseIdsSincePeer.add(stackTopId);
      } else if (isMoveTop || stackTopId === ledger.lastStackTopId) {
        ledger.directToken = nextDirectTokenId();
        ledger.directTokenSincePeer = ledger.directToken;
      }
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
    if (source === 'peer') {
      const ledger = ledgerFor(target.store, target.entityId);
      const { nonMove, stackTopId, stackIds } = entityUndoSignatures(state, target.modelId, target.entityId);
      resetPeerEpoch(ledger, nonMove, stackTopId, stackIds);
      continue;
    }
    for (const id of [target.entityId, ...carriedElementsOf(target.store, target.entityId)]) {
      const ledger = ledgerFor(target.store, id);
      ledger.netMove = [ledger.netMove[0] + move[0], ledger.netMove[1] + move[1], ledger.netMove[2] + move[2]];
      ledger.ownMoveSeq++;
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
    if (source === 'peer') {
      const ledger = ledgerFor(target.store, target.entityId);
      const { nonMove, stackTopId, stackIds } = entityUndoSignatures(state, target.modelId, target.entityId);
      resetPeerEpoch(ledger, nonMove, stackTopId, stackIds);
      continue;
    }
    for (const id of [target.entityId, ...carriedElementsOf(target.store, target.entityId)]) {
      const ledger = ledgerFor(target.store, id);
      ledger.netTurn += angle;
      ledger.ownTurnSeq++;
    }
  }
}
