// SPDX-License-Identifier: MPL-2.0
import { historyForEntity, historyRow, identifyImportedPropertyRow } from './indexed-mutation-history.js';
import type { Mutation, NewEntity } from './types.js';

type IndexedEdit = { row: Mutation; position: number };
type OwnerHistory = {
  byId: Map<string, IndexedEdit>;
  lastOutsideWrite: Map<string, number>;
  appliedSets: Set<string>;
};

function hasIdentity(row: Mutation): boolean {
  return typeof row.id === 'string' && row.id.trim() !== '';
}

function propertyEdit(row: Mutation): boolean {
  if (!row.psetName || row.renamedPath) return false;
  switch (row.type) {
    case 'CREATE_PROPERTY':
    case 'UPDATE_PROPERTY':
    case 'DELETE_PROPERTY':
    case 'CREATE_PROPERTY_SET':
    case 'DELETE_PROPERTY_SET':
      return true;
    default:
      return false;
  }
}

function operation(row: Mutation): Mutation['type'] {
  return row.type === 'CREATE_PROPERTY' ? 'UPDATE_PROPERTY' : row.type;
}

function sameEdit(a: Mutation, b: Mutation): boolean {
  return a.entityId === b.entityId && a.psetName === b.psetName && a.propName === b.propName
    && a.besidePredefined === b.besidePredefined && operation(a) === operation(b);
}

export interface ImportedMutationJournal {
  prepare(mutations: Mutation[]): void;
  recordCreation(mutation: Mutation): boolean;
  beginPropertyEdit(mutation: Mutation): number | false | undefined;
  finishPropertyEdit(mutation: Mutation, previousLength: number): void;
}

/** Remember which property edits the receiving view already recorded. Retrying
 * a stream keeps those edits in place. An undo or a later local edit to that
 * set lets the incoming edit take effect again at the current position. */
export function importedMutationJournal(history: Mutation[], modelId: string,
  restoredEntity: (id: number) => NewEntity | undefined): ImportedMutationJournal {
  const owners = new Map<number, OwnerHistory>();
  return {
    prepare(mutations) {
      const incoming = new Map(mutations.filter(row => propertyEdit(row) && hasIdentity(row)).map(row => [row.id, row]));
      for (const { entityId } of incoming.values()) {
        if (owners.has(entityId)) continue;
        const byId = new Map<string, IndexedEdit>();
        const lastOutsideWrite = new Map<string, number>();
        for (const [position, row] of historyForEntity(history, entityId).entries()) {
          if (!row.psetName) continue;
          if (propertyEdit(row)) {
            const edit = { row, position };
            byId.set(row.id, edit);
            if (row.replayedFromId) byId.set(row.replayedFromId, edit);
            const covered = incoming.get(row.id) ?? (row.replayedFromId ? incoming.get(row.replayedFromId) : undefined);
            if (covered && sameEdit(covered, row)) continue;
          } else if (!row.type.includes('PROPERTY')) {
            continue;
          }
          if (!row.undone) lastOutsideWrite.set(row.psetName, position);
        }
        owners.set(entityId, { byId, lastOutsideWrite, appliedSets: new Set() });
      }
    },
    recordCreation(mutation) {
      const entity = restoredEntity(mutation.entityId);
      if (!entity?.creationId || entity.creationId !== mutation.id) return false;
      if (!historyRow(history, mutation.id)) {
        history.push({ id: mutation.id, type: 'CREATE_ENTITY', timestamp: mutation.timestamp, modelId,
          entityId: entity.expressId, attributeName: entity.type });
      }
      return true;
    },
    beginPropertyEdit(mutation) {
      if (!propertyEdit(mutation) || !hasIdentity(mutation)) return undefined;
      const owner = owners.get(mutation.entityId);
      const known = owner?.byId.get(mutation.id);
      const name = mutation.psetName ?? '';
      const laterWrite = owner?.lastOutsideWrite.get(name) ?? -1;
      if (known && !known.row.undone && known.position >= laterWrite
        && !owner?.appliedSets.has(name) && sameEdit(known.row, mutation)) return false;
      return history.length;
    },
    finishPropertyEdit(mutation, previousLength) {
      if (history.length === previousLength) return;
      // A partial import can already contain a later edit. Replay it if this
      // batch applies a missing earlier edit to the same set.
      owners.get(mutation.entityId)?.appliedSets.add(mutation.psetName ?? '');
      identifyImportedPropertyRow(history, previousLength, mutation);
    },
  };
}
