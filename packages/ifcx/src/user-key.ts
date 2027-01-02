/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { USER_PREFIX } from './integer-json-constants.js';

/**
 * `user::<Set>::<Name>` keys, so that every set and property name reads back as
 * it was written (#15572).
 *
 * The set name ends at the first `::`; the rest is the property name, whatever
 * it holds. A set name that would move that point (it contains `::`, ends in
 * `:`, or is empty) follows a further `::`, with its `:` as `%3A` and its `%` as
 * `%25`: `user::::A%3A%3AB::C` is "C" of "A::B", `user::A::B::C` is "B::C" of "A".
 */
export function userPropertyKey(setName: string, name: string): string {
  return `${USER_PREFIX}${writtenSetName(setName)}::${name}`;
}

/** Split a `user::` key into set and property name; null when it does not name both. */
export function parseUserKey(key: string): { setName: string; name: string } | null {
  if (!key.startsWith(USER_PREFIX)) return null;
  const rest = key.slice(USER_PREFIX.length);
  const isEscaped = rest.startsWith('::');
  const end = rest.indexOf('::', isEscaped ? 2 : 0);
  if (end < 0) return null;
  const written = rest.slice(0, end);
  const setName = isEscaped
    ? written.slice(2).replace(/%(3A|25)/g, (_, code: string) => (code === '3A' ? ':' : '%'))
    : written;
  // Anything `userPropertyKey` would write in another way is not one of its keys.
  return writtenSetName(setName) === written ? { setName, name: rest.slice(end + 2) } : null;
}

function writtenSetName(setName: string): string {
  if (setName !== '' && !setName.includes('::') && !setName.endsWith(':')) return setName;
  return `::${setName.replace(/[%:]/g, (char) => (char === ':' ? '%3A' : '%25'))}`;
}
