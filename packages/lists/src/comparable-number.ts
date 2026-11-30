/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The number a comparison operand stands for, or NaN (which compares false
 * both ways) when it is blank: `Number('')` and `Number('  ')` are 0, so a
 * blank text property satisfied `< 5` as though it held zero.
 */
export function comparableNumber(value: unknown): number {
  return typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);
}
