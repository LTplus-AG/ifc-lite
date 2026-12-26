/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Normalize arbitrary type-property values to scalars for CLI query outputs. */
export function normalizePropertyValue(value: unknown): string | number | boolean | null {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch (err) {
    // Cyclic structures or BigInt values that JSON.stringify can't handle —
    // log so the CLI surface is debuggable and fall back to String coercion.
    console.warn('[headless-backend] normalizePropertyValue: JSON.stringify failed', err);
    return String(value);
  }
}
