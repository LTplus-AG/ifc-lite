/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unwrap a `{ literal: string }` STEP-quoting marker (#14568) without pulling
 * `@ifc-lite/parser`'s `SpatialHierarchyBuilder` into startup/UI chunks.
 */
export function authoredText(value: unknown): unknown {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
    ? value.literal : value;
}

/** The Name a created entity was authored with. */
export function authoredElementName(record: { readonly attributes?: readonly unknown[] } | null | undefined): string {
  const name = authoredText(record?.attributes?.[2]);
  return typeof name === 'string' ? name : '';
}
