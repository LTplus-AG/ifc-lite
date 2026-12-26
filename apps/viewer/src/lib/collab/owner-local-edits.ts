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
  seenThrough: number;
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
      seenThrough: 0,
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

// The store replaces the Undo array on edit, Undo and Redo. Share its index
// across every path scanned on join/leave. Keep only a scalar watermark on
// each mesh, so a mesh cannot retain old stacks or unrelated mutation ids.
interface UndoIndex {
  translations: LedgerState['mutationMeshTranslations'];
  modelId: string;
  offset?: number;
  stackIds: Map<string, number>;
  byEntity: Map<number, { nonMove: string[]; move: string[] }>;
  through: number;
}
const indexes = new WeakMap<object, UndoIndex>();
const ordinals = new WeakMap<object, number>();
let sequence = 0;
const noIds = new Map<string, number>();

export function entityUndoSignatures(state: LedgerState, modelId: string, entityId: number) {
  const stack = state.undoStacks?.get(modelId);
  if (!stack?.length) return { nonMove: '', move: '', stackTopId: '', stackIds: noIds, through: 0 };
  const translations = state.mutationMeshTranslations;
  const offset = state.models?.get(modelId)?.idOffset;
  let index = indexes.get(stack);
  if (!index || index.translations !== translations || index.modelId !== modelId || index.offset !== offset) {
    const byEntity: UndoIndex['byEntity'] = new Map();
    const stackIds = new Map<string, number>();
    const append = (id: number, kind: 'move' | 'nonMove', mutationId: string) => {
      let row = byEntity.get(id);
      if (!row) byEntity.set(id, (row = { nonMove: [], move: [] }));
      row[kind].push(mutationId);
    };
    // Another mesh can have indexed an edit that is currently undone.
    // Only count ordinals present in this snapshot when advancing a mesh.
    let through = 0;
    for (const mutation of stack) {
      let ordinal = ordinals.get(mutation);
      if (ordinal === undefined) ordinals.set(mutation, (ordinal = ++sequence));
      stackIds.set(mutation.id, ordinal);
      through = Math.max(through, ordinal);
      const move = translations?.get(mutation.id);
      if (move) {
        append(mutation.entityId, 'move', mutation.id);
        const moved = resolveEntity(state, modelId, move.globalId)?.entityId;
        if (moved !== undefined && moved !== mutation.entityId) append(moved, 'move', mutation.id);
      } else if (isShapeOrPlacementMutation(mutation)) append(mutation.entityId, 'nonMove', mutation.id);
    }
    index = { translations, modelId, offset, stackIds, byEntity, through };
    indexes.set(stack, index);
  }
  const row = index.byEntity.get(entityId);
  return {
    nonMove: row?.nonMove.join(',') ?? '', move: row?.move.join(',') ?? '',
    stackTopId: stack[stack.length - 1].id, stackIds: index.stackIds, through: index.through,
  };
}

export function activeReplaceCausesSig(causeIds: ReadonlySet<string>, stackIds: ReadonlyMap<string, number>): string {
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

function resetPeerEpoch(ledger: LocalEditLedger, nonMoveUndoSig: string, stackTopId: string, through: number): void {
  ledger.peerEpoch++;
  ledger.directTokenSincePeer = 0;
  ledger.replaceCauseIdsSincePeer.clear();
  ledger.peerNonMoveUndoSig = nonMoveUndoSig;
  ledger.netMove = [0, 0, 0];
  ledger.netTurn = 0;
  ledger.lastStackTopId = stackTopId;
  ledger.seenThrough = Math.max(ledger.seenThrough, through);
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
    const { nonMove, stackTopId, stackIds, through } = entityUndoSignatures(state, target.modelId, target.entityId);
    if (source === 'peer') {
      resetPeerEpoch(ledger, nonMove, stackTopId, through);
      continue;
    }
    if (causeId !== undefined) {
      // Explicit cause captured synchronously when the remesh was requested (empty/known id = Undo/Redo replay).
      if (causeId && (stackIds.get(causeId) ?? 0) > ledger.seenThrough) {
        ledger.replaceCauseIds.add(causeId);
        ledger.replaceCauseIdsSincePeer.add(causeId);
      }
    } else {
      const isMoveTop = Boolean(stackTopId && state.mutationMeshTranslations?.has(stackTopId));
      if (!isMoveTop && stackTopId && (stackIds.get(stackTopId) ?? 0) > ledger.seenThrough) {
        ledger.replaceCauseIds.add(stackTopId);
        ledger.replaceCauseIdsSincePeer.add(stackTopId);
      } else if (isMoveTop || stackTopId === ledger.lastStackTopId) {
        ledger.directToken = nextDirectTokenId();
        ledger.directTokenSincePeer = ledger.directToken;
      }
    }
    ledger.seenThrough = Math.max(ledger.seenThrough, through);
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
  // A peer placement changes neither our unsent shape nor our relative movement.
  if (source !== 'own') return;
  if (Math.hypot(move[0], move[1], move[2]) < 1e-9) return;
  for (const globalId of globalIds) {
    const target = resolveEntity(state, modelId, globalId);
    if (!target) continue;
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
  // A peer placement changes neither our unsent shape nor our relative movement.
  if (source !== 'own') return;
  for (const [globalId, { angle }] of updates) {
    if (Math.abs(angle) < 1e-9) continue;
    const target = resolveEntity(state, undefined, globalId);
    if (!target) continue;
    for (const id of [target.entityId, ...carriedElementsOf(target.store, target.entityId)]) {
      const ledger = ledgerFor(target.store, id);
      ledger.netTurn += angle;
      ledger.ownTurnSeq++;
    }
  }
}
