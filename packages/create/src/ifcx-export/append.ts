/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Add an item to the list a map has for a key. */
export function append<K, T>(lists: Map<K, T[]>, key: K, item: T): void {
  const found = lists.get(key);
  if (found) found.push(item);
  else lists.set(key, [item]);
}
