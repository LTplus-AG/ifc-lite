/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * References take two forms in our attribute graph:
 *   - number (the parser normalises `#123` → 123 when reading source)
 *   - string `#123` (overlay entities created via `editor.addEntity`
 *     carry the raw `#X` form straight through)
 * Treat both as valid so the chain walker works for source-buffer
 * AND overlay-only entities — it's the same conceptual reference.
 */
export function asExpressIdRef(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.startsWith('#')) {
    const id = parseInt(value.slice(1), 10);
    return Number.isFinite(id) ? id : null;
  }
  return null;
}
