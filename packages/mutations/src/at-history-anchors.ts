// SPDX-License-Identifier: MPL-2.0
import type { Mutation } from './types.js';

/** Outside a draft, restoring a created relationship appends its rows. Put them back before
 * their saved successors so a later member deletion still follows the attachment (#15377).
 * Preserve the order of the restored rows even if some successors have since disappeared. */
export function atHistoryAnchors(
  rows: Iterable<Mutation>, entries: readonly Mutation[], anchors: readonly (string | null)[],
): Mutation[] {
  const restored = new Set(entries.map(row => row.id));
  const before = new Map<string, number>();
  anchors.forEach((id, i) => { if (id !== null) before.set(id, i); });
  const ordered: Mutation[] = [];
  let next = 0;
  for (const row of rows) {
    if (restored.has(row.id)) continue;
    const end = before.get(row.id);
    if (end !== undefined) while (next <= end) ordered.push(entries[next++]!);
    ordered.push(row);
  }
  while (next < entries.length) ordered.push(entries[next++]!);
  return ordered;
}
