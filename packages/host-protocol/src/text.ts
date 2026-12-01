/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * String lengths as the published JSON Schemas count them. JSON Schema's
 * `maxLength` counts code points; JavaScript's `.length` counts UTF-16 code
 * units, so a character outside the Basic Multilingual Plane (an emoji) is one
 * for the schema and two for `.length`. Every length limit of the protocol is
 * checked with these, so the schema and the viewer accept the same strings.
 */

/** The number of code points: a surrogate pair counts once, a lone surrogate once (as JSON Schema validators count). */
export function codePointLength(value: string): number {
  let count = value.length;
  for (let i = 0; i < value.length - 1; i++) {
    const high = value.charCodeAt(i);
    if (high >= 0xd800 && high <= 0xdbff) {
      const low = value.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) { count -= 1; i += 1; }
    }
  }
  return count;
}

/** Whether `value` has at most `max` code points. A string of at most `max` code units always has, so it is not counted. */
export function withinCodePoints(value: string, max: number): boolean {
  return value.length <= max || codePointLength(value) <= max;
}
