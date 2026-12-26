/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified reconciliation decision engine, O(1) geometry edge index, and
 * revision-bound `Representation` freshness tracker for owner-side 3D mesh
 * hydration (#14903).
 *
 * Local-edit detection is delegated to the record-based ledger in
 * `owner-local-edits.ts`, so this module contains zero vertex/origin
 * coordinate sampling or tolerance heuristics.
 */

/** Sentinel stored in `rec.synced` when a multi-blob update hydrated only a subset of blobs. */
export const INCOMPLETE_SYNC_KEY = '\0incomplete';

export type PeerElementState =
  | { kind: 'present'; hashesKey: string; ready: boolean; repRevisionMatched: boolean }
  | { kind: 'cleared' }
  | { kind: 'deleted' };

export type SyncedBaseline =
  | { kind: 'none' }
  | { kind: 'unchecked'; hashesKey: string }
  | { kind: 'synced'; hashesKey: string };

export interface OwnerElementState {
  phase: 'live' | 'rejoin';
  rejoinedExisting: boolean;
  storeExistedInRoom: boolean;
  hasLocalEntity: boolean;
  hasOwnFile: boolean;
  hasLocalMesh: boolean;
  ownerEdited: boolean;
  screenHashesKey: string | null;
}

export interface OwnerGeometryDecision {
  mesh: 'noop' | 'record-seed' | 'record-unchecked' | 'hydrate' | 'clear' | 'prune-deleted';
  clearUndo: boolean;
  warning: 'none' | 'local-conflict' | 'local-unsynced' | 'reopened-not-synced' | 'away-missed' | 'shape-not-in-file';
  updateBaseline: 'keep' | 'set-synced' | 'set-unchecked' | 'delete-synced';
}

export interface ScreenShapeSnapshot {
  /** Verified room hashes, `''` for confirmed clear, `INCOMPLETE_SYNC_KEY` for partial, or `null` for reopened-unchecked. */
  hashesKey: string | null;
}

const NOOP: OwnerGeometryDecision = { mesh: 'noop', clearUndo: false, warning: 'none', updateBaseline: 'keep' };

function peerChangedSince(peer: PeerElementState, lastCommon: SyncedBaseline): boolean {
  if (lastCommon.kind === 'synced') {
    if (peer.kind === 'present') return lastCommon.hashesKey !== peer.hashesKey;
    if (peer.kind === 'cleared') return lastCommon.hashesKey !== '';
    return true;
  }
  if (lastCommon.kind === 'unchecked') {
    return peer.kind !== 'present' || lastCommon.hashesKey !== peer.hashesKey;
  }
  return peer.kind === 'present';
}

/** Single decision point for owner-side geometry reconciliation across live updates, seeds, reopened files, room switches, and offline edits. */
export function decideOwnerGeometry(
  owner: OwnerElementState,
  peer: PeerElementState,
  lastCommon: SyncedBaseline,
): OwnerGeometryDecision {
  if (owner.phase === 'live') {
    if (owner.ownerEdited) return { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' };
    if (peer.kind === 'deleted') {
      return { mesh: 'prune-deleted', clearUndo: true, warning: 'none', updateBaseline: 'delete-synced' };
    }
    if (peer.kind === 'cleared') {
      return { mesh: 'clear', clearUndo: true, warning: owner.hasOwnFile ? 'shape-not-in-file' : 'none', updateBaseline: 'set-synced' };
    }
    if (!peer.ready) return NOOP;
    return {
      mesh: 'hydrate',
      clearUndo: true,
      warning: owner.hasOwnFile && !peer.repRevisionMatched ? 'shape-not-in-file' : 'none',
      updateBaseline: 'set-synced',
    };
  }

  // Initial seed of a brand-new room: any pre-join own edits were seeded into this room.
  if (!owner.rejoinedExisting && !owner.storeExistedInRoom) {
    if (peer.kind !== 'present' || !peer.ready || !owner.hasLocalEntity) return NOOP;
    if (!owner.hasLocalMesh) {
      return {
        mesh: 'hydrate',
        clearUndo: true,
        warning: owner.hasOwnFile && !peer.repRevisionMatched ? 'shape-not-in-file' : 'none',
        updateBaseline: 'set-synced',
      };
    }
    return { mesh: 'record-seed', clearUndo: false, warning: 'none', updateBaseline: 'set-synced' };
  }

  // First visit to an existing room (freshly reopened file, restored session, or pre-join edits).
  if (owner.rejoinedExisting && !owner.storeExistedInRoom) {
    if (peer.kind !== 'present') return NOOP;
    if (!owner.hasLocalEntity) return { mesh: 'noop', clearUndo: false, warning: 'away-missed', updateBaseline: 'keep' };
    if (!peer.ready) return NOOP;
    // Protect pre-join own edits / restored edits on first visit instead of silently overwriting them.
    if (owner.ownerEdited) {
      return { mesh: 'noop', clearUndo: false, warning: 'local-conflict', updateBaseline: 'keep' };
    }
    if (!owner.hasLocalMesh) return { mesh: 'hydrate', clearUndo: false, warning: 'none', updateBaseline: 'set-synced' };
    return { mesh: 'record-unchecked', clearUndo: false, warning: 'reopened-not-synced', updateBaseline: 'set-unchecked' };
  }

  // Rejoin with the same open store: check owner's edit ledger FIRST across present, clear, and delete.
  const peerChanged = peerChangedSince(peer, lastCommon);
  if (owner.ownerEdited) {
    return { mesh: 'noop', clearUndo: false, warning: peerChanged ? 'local-conflict' : 'local-unsynced', updateBaseline: 'keep' };
  }

  if (peer.kind === 'deleted') {
    if (lastCommon.kind === 'none') return NOOP;
    return { mesh: 'prune-deleted', clearUndo: true, warning: 'away-missed', updateBaseline: 'delete-synced' };
  }

  if (peer.kind === 'cleared') {
    if (lastCommon.kind === 'none') return NOOP;
    const screenAlreadyEmpty = owner.screenHashesKey === '' && !owner.hasLocalMesh;
    if (!peerChanged && screenAlreadyEmpty) return NOOP;
    return {
      mesh: 'clear',
      clearUndo: true,
      warning: owner.hasOwnFile ? 'shape-not-in-file' : 'none',
      updateBaseline: 'set-synced',
    };
  }

  if (!owner.hasLocalEntity) return { mesh: 'noop', clearUndo: false, warning: 'away-missed', updateBaseline: 'keep' };
  if (!peer.ready) return NOOP;

  if (lastCommon.kind === 'unchecked' && !peerChanged) {
    if (!owner.hasLocalMesh) {
      return {
        mesh: 'hydrate',
        clearUndo: true,
        warning: owner.hasOwnFile && !peer.repRevisionMatched ? 'shape-not-in-file' : 'none',
        updateBaseline: 'set-synced',
      };
    }
    return { mesh: 'noop', clearUndo: false, warning: 'reopened-not-synced', updateBaseline: 'keep' };
  }

  const screenMatches = owner.screenHashesKey === peer.hashesKey && owner.hasLocalMesh;
  if (screenMatches) {
    return { mesh: 'noop', clearUndo: false, warning: 'none', updateBaseline: peerChanged ? 'set-synced' : 'keep' };
  }

  return {
    mesh: 'hydrate',
    clearUndo: true,
    warning: owner.hasOwnFile && !peer.repRevisionMatched ? 'shape-not-in-file' : 'none',
    updateBaseline: 'set-synced',
  };
}

/** Bidirectional O(1)-amortized index between room `geomId`s and referencing `entityPath`s. */
export class GeomPathIndex {
  private readonly geomIdToPaths = new Map<string, Set<string>>();
  private readonly pathToGeomIds = new Map<string, Set<string>>();

  replacePath(entityPath: string, geomIds: readonly string[]): void {
    this.deletePath(entityPath);
    if (geomIds.length === 0) return;
    const ids = new Set<string>();
    for (const geomId of geomIds) {
      ids.add(geomId);
      let paths = this.geomIdToPaths.get(geomId);
      if (!paths) this.geomIdToPaths.set(geomId, (paths = new Set()));
      paths.add(entityPath);
    }
    this.pathToGeomIds.set(entityPath, ids);
  }

  deletePath(entityPath: string): void {
    const prev = this.pathToGeomIds.get(entityPath);
    if (!prev) return;
    for (const geomId of prev) {
      const paths = this.geomIdToPaths.get(geomId);
      if (!paths) continue;
      paths.delete(entityPath);
      if (paths.size === 0) this.geomIdToPaths.delete(geomId);
    }
    this.pathToGeomIds.delete(entityPath);
  }

  pathsFor(geomId: string): ReadonlySet<string> | undefined {
    return this.geomIdToPaths.get(geomId);
  }

  clear(): void {
    this.geomIdToPaths.clear();
    this.pathToGeomIds.clear();
  }
}

interface RepMark {
  geomIdsKey: string;
  hashesKey: string | null;
}

/** Binds remote STEP `Representation` suppression to the exact shape revision whose write succeeded. */
export class RepFreshnessTracker {
  private readonly marks = new Map<string, RepMark>();

  markRemoteRep(entityPath: string, geomIds: readonly string[], readyHashesKey: string | null): void {
    this.marks.set(entityPath, { geomIdsKey: geomIds.join(','), hashesKey: readyHashesKey });
  }

  lockPendingHashes(entityPath: string, geomIds: readonly string[], readyHashesKey: string): void {
    const mark = this.marks.get(entityPath);
    if (!mark || mark.hashesKey !== null) return;
    if (mark.geomIdsKey === geomIds.join(',')) mark.hashesKey = readyHashesKey;
  }

  invalidateIfGeometryDiffers(entityPath: string, geomIds: readonly string[], readyHashesKey: string | null): void {
    const mark = this.marks.get(entityPath);
    if (!mark) return;
    if (mark.geomIdsKey !== geomIds.join(',')) {
      this.marks.delete(entityPath);
      return;
    }
    if (mark.hashesKey !== null && readyHashesKey !== null && mark.hashesKey !== readyHashesKey) {
      this.marks.delete(entityPath);
    }
  }

  consumeForHashes(entityPath: string, expectedHashesKey: string): boolean {
    const mark = this.marks.get(entityPath);
    if (!mark) return false;
    const matched = expectedHashesKey.length > 0 && mark.hashesKey === expectedHashesKey;
    this.marks.delete(entityPath);
    return matched;
  }

  delete(entityPath: string): void {
    this.marks.delete(entityPath);
  }

  clear(): void {
    this.marks.clear();
  }
}
