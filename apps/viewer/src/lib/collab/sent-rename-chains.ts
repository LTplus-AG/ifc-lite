/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';

export type SetGroup = 'property' | 'quantity';

export interface CreatedMember {
  name: string; value: Mutation['newValue']; dataType?: string;
  type?: Mutation['valueType']; quantityType?: Mutation['quantityType']; unit?: Mutation['unit'];
}

export function createdMembers({ type, propName, newValue }: Mutation): CreatedMember[] | undefined {
  if (propName !== undefined || (type !== 'CREATE_PROPERTY_SET' && type !== 'CREATE_QUANTITY')) return undefined;
  // The mutation history stores the rows of a created set in the single-value field.
  const rows: unknown[] = Array.isArray(newValue) ? newValue : [];
  return rows.filter((row): row is CreatedMember =>
    !!row && typeof row === 'object' && 'name' in row && typeof row.name === 'string' && 'value' in row);
}

export const isWholeSetDelete = (mutation: Mutation): boolean =>
  (mutation.type === 'DELETE_PROPERTY_SET' || mutation.type === 'DELETE_QUANTITY_SET')
  && !mutation.setGlobalId && !mutation.besidePredefined;

export const isMemberDelete = (mutation: Mutation): boolean =>
  mutation.type === 'DELETE_PROPERTY' || mutation.type === 'DELETE_QUANTITY';

export const isSetRemoval = (mutation: Mutation): boolean =>
  mutation.type === 'DELETE_PROPERTY_SET' || mutation.type === 'DELETE_QUANTITY_SET'
  || mutation.type === 'DETACH_PROPERTY_SET' || mutation.type === 'DETACH_QUANTITY_SET';

export const matchesSet = (mutation: Mutation, entityId: number, group: SetGroup, set: string): boolean =>
  mutation.entityId === entityId && mutation.psetName === set
  && mutation.type.includes(group === 'property' ? 'PROPERTY' : 'QUANTITY');

interface MissingSetState {
  whole: boolean;
  props: Set<string>;
}

/**
 * Collect every local `renamedPath.operation` on `(entityId, group)` invalidated
 * when `set` is deleted: first any local rename touching `set` (source or
 * destination, sent or unsent), then transitively any later local rename whose
 * `from` path depended on a destination created by a dropped rename and not
 * recreated by a surviving write.
 */
export function collectDroppedRenameOps(
  mutations: readonly Mutation[],
  originOf: (id: string) => 'sent' | 'theirs' | 'dropped' | undefined,
  entityId: number,
  group: SetGroup,
  set: string,
  reverted: ReadonlySet<string>,
  sentNamesOf?: (id: string) => ReadonlySet<string> | undefined,
): Set<string> {
  const token = group === 'property' ? 'PROPERTY' : 'QUANTITY';
  const ops = new Set<string>();
  const active: Mutation[] = [];
  for (const m of mutations) {
    if (reverted.has(m.id) || m.entityId !== entityId || !m.type.includes(token)) continue;
    const origin = originOf(m.id);
    if (origin === 'dropped') continue;
    active.push(m);
    if (origin !== 'theirs' && m.psetName === set && m.renamedPath) {
      ops.add(m.renamedPath.operation);
    }
  }
  if (ops.size === 0) return ops;

  const missing = new Map<string, MissingSetState>();
  const ensure = (name: string): MissingSetState => {
    let state = missing.get(name);
    if (!state) missing.set(name, state = { whole: false, props: new Set() });
    return state;
  };
  const recordMissingDestination = (m: Mutation): void => {
    const to = m.renamedPath?.to;
    if (!to) return;
    if (m.type === 'CREATE_PROPERTY_SET') {
      const rows = createdMembers(m) ?? [];
      const sent = sentNamesOf?.(m.id);
      const unsentRows = sent ? rows.filter((row) => !sent.has(row.name)) : rows;
      if (unsentRows.length > 0 || (to.propName !== undefined && !sent?.has(to.propName))) {
        const state = ensure(to.psetName);
        if (!sent || sent.size === 0) state.whole = true;
        for (const row of unsentRows) state.props.add(row.name);
        if (to.propName !== undefined && !sent?.has(to.propName)) state.props.add(to.propName);
      }
    } else if ((m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY') && to.propName !== undefined) {
      ensure(to.psetName).props.add(to.propName);
    }
  };
  const isMissingFrom = (from: { psetName: string; propName?: string }): boolean => {
    const state = missing.get(from.psetName);
    if (!state) return false;
    return from.propName === undefined
      ? (state.whole || state.props.size > 0)
      : (state.whole || state.props.has(from.propName));
  };

  for (const m of active) {
    const origin = originOf(m.id);
    if (origin !== 'theirs' && m.renamedPath) {
      const { from, operation } = m.renamedPath;
      if (ops.has(operation) || isMissingFrom(from)) {
        ops.add(operation);
        // Only an unsent destination half disappears when this rename drops;
        // an already-sent destination still exists in the room for later hops.
        if (origin === undefined) {
          recordMissingDestination(m);
          continue;
        }
      }
    }
    if (!m.psetName) continue;
    const state = missing.get(m.psetName);
    if (!state) continue;
    const rows = createdMembers(m);
    if (rows) {
      state.whole = false;
      for (const row of rows) state.props.delete(row.name);
    } else if (isWholeSetDelete(m)) {
      missing.delete(m.psetName);
      continue;
    } else if (isMemberDelete(m) && m.propName !== undefined) {
      state.props.delete(m.propName);
    } else if ((m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY') && m.propName !== undefined) {
      state.whole = false;
      state.props.delete(m.propName);
    }
    if (!state.whole && state.props.size === 0) missing.delete(m.psetName);
  }
  return ops;
}
