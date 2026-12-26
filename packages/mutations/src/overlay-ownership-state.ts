/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from './mutable-property-view.js';
import { tryCooperativeOverlay } from './cooperative-overlay-access.js';
import { historyRewriteCount } from './indexed-mutation-history.js';
import { readEntitySnapshot } from './entity-read-barrier.js';
import type { EntityTypeMutation, IfcAttributeValue, Mutation, NewEntity } from './types.js';

/** Read-only snapshot of a session-created entity that was deleted and may still be restored (#15403). */
export interface ForgottenCreatedEntitySnapshot {
  readonly expressId: number;
  readonly entity?: NewEntity;
  readonly history: readonly Mutation[];
  readonly typeMutation: EntityTypeMutation | null;
  readonly positionalAttrs: ReadonlyMap<number, IfcAttributeValue> | null;
  readonly attributeMutations: readonly { readonly name: string; readonly value: string }[];
}

/**
 * Monotonic counter of non-append rewrites on `view`'s mutation journal
 * (`erase`, `replaceRow`, `reinstate`, `splice`/replace, `clear`, or `restoreOverlay`).
 * Forked atomic drafts inherit their parent's counter and advance it on any
 * non-append rewrite inside the draft, so matching `journalRewriteCount` plus
 * `overlayRestoreCount` guarantees append-only journal growth (#15403).
 * Returns `-1` for unregistered test-mock views.
 */
export function journalRewriteCount(view: MutablePropertyView): number {
  const access = tryCooperativeOverlay(view);
  return access ? historyRewriteCount(access.capture().mutationHistory) : -1;
}

const isFrozenOrPrim = (v: unknown): boolean => !v || typeof v !== 'object' || Object.isFrozen(v);
const copyHistoryRow = (row: Mutation): Mutation => (
  isFrozenOrPrim(row.oldValue) && isFrozenOrPrim(row.newValue) && !row.setOverlay && !row.rows
    ? { ...row }
    : structuredClone(row)
);

/**
 * Read-only snapshots of deleted session-created entities still stashed for
 * undo/redo or snapshot restore, so copy-on-write isolation can protect any
 * shared records they referenced while `view.isDeleted(id)` keeps them out of
 * active sharing (#15403).
 *
 * Older V1 snapshot DTOs that omitted `createdEntity` still load cleanly for
 * backwards compatibility, but cannot recover an absent creation body from
 * `CREATE_ENTITY` alone.
 */
export function forgottenCreatedEntities(view: MutablePropertyView): readonly ForgottenCreatedEntitySnapshot[] {
  const access = tryCooperativeOverlay(view);
  if (!access) return [];
  const { forgottenEntityOverlay } = access.capture();
  if (forgottenEntityOverlay.size === 0) return [];
  const out: ForgottenCreatedEntitySnapshot[] = [];
  for (const [expressId, stash] of forgottenEntityOverlay) {
    out.push({
      expressId,
      ...(stash.createdEntity && { entity: Object.isFrozen(stash.createdEntity) ? stash.createdEntity : readEntitySnapshot(stash.createdEntity) }),
      history: stash.historyEntries.map(copyHistoryRow),
      typeMutation: stash.typeMutation ? { ...stash.typeMutation } : null,
      positionalAttrs: stash.positionalAttrs && stash.positionalAttrs.size ? structuredClone(stash.positionalAttrs) : null,
      attributeMutations: stash.attributeEntries.map(([key, m]) => ({
        name: key.slice(key.indexOf(':attr:') + 6),
        value: m.value,
      })),
    });
  }
  return out;
}
