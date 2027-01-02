/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as Y from 'yjs';

type Writers = Map<string | null, number | number[]>;

/**
 * The clients that inserted each (parent type, key) in `tr`, read off the
 * structs the transaction added: for every client whose clock advanced, the
 * items from its `beforeState` clock onward are exactly this transaction's
 * insertions (a struct store is clock-ordered per client, so the scan walks
 * back from the tail and stops at the first older struct). Cost is the
 * transaction's size, not the document's or a key's history. A map write is
 * keyed by its `parentSub`; an array insertion by `null`, matching the `null`
 * key `Transaction.changed` reports for array-shaped changes.
 */
export function writersInTransaction(
  tr: Y.Transaction,
): { writers: Map<object, Writers>; fallback: number } {
  // Deletes have no struct. Attribute them to the largest clock advance,
  // keeping the first on ties, or to the local client for local changes.
  let fallback = tr.local ? tr.doc.clientID : -1;
  let bestDelta = 0;
  const out = new Map<object, Writers>();
  const changed: ReadonlyMap<object, Set<string | null>> = tr.changed;
  for (const [client, after] of tr.afterState) {
    const before = tr.beforeState.get(client) ?? 0;
    if (after <= before) continue;
    if (!tr.local && after - before > bestDelta) {
      bestDelta = after - before;
      fallback = client;
    }
    const structs = tr.doc.store.clients.get(client) ?? [];
    for (let i = structs.length - 1; i >= 0; i--) {
      const struct = structs[i];
      if (struct.id.clock + struct.length <= before) break;
      if (!(struct instanceof Y.Item) || !(struct.parent instanceof Y.AbstractType)) continue;
      const key = struct.parentSub;
      // Nested items of a newly inserted subtree need no attribution if
      // afterTransaction won't visit them.
      if (!changed.get(struct.parent)?.has(key)) continue;
      let byKey = out.get(struct.parent);
      if (!byKey) out.set(struct.parent, byKey = new Map());
      const clients = byKey.get(key);
      // Each client has one contiguous turn in the outer Map traversal.
      // A repeat for this key can only be the last writer we recorded.
      if (clients === undefined) byKey.set(key, client);
      else if (typeof clients === 'number') {
        if (clients !== client) byKey.set(key, [clients, client]);
      } else if (clients.at(-1) !== client) clients.push(client);
    }
  }
  return { writers: out, fallback };
}
