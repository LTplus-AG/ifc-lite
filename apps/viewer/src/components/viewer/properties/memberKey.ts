/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Names one member of a property or quantity set in a `Set`. The length of the set name at the end
 * tells `Q:X` with `A` from `Q` with `X:A` (#14841). It starts with the set name, so `Qto_` still
 * finds quantities.
 */
export function memberKey(setName: string, member: string): string {
  return `${setName}:${member}:${setName.length}`;
}
