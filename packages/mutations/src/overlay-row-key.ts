/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The key of one property or quantity row in the overlay, used in memory only. The length of the set
 * name parts it from the member, so no two sets and members share a key, whatever characters they
 * have (#14841). A record and a saved session keep `propertyKey` / `quantityKey` or both names.
 */
export function overlayRowKey(entityId: number, setName: string, member: string): string {
  return overlayRowPrefix(entityId, setName) + member;
}

/** The start of the row keys of that set, and of no other set. */
export function overlayRowPrefix(entityId: number, setName: string): string {
  return `${entityId}:${setName.length}:${setName}:`;
}

/** The keys in `keys` of the rows of that set, also of members that the session added to a set of the file. */
export function overlayRowsOfSet(keys: ReadonlySet<string> | undefined, entityId: number, setName: string): string[] {
  const prefix = overlayRowPrefix(entityId, setName);
  return [...(keys ?? [])].filter(key => key.startsWith(prefix));
}
