/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isModelSelector, type ModelSelector } from '@ifc-lite/flow-nodes';
import { featureRefusal } from '@/lib/feature-refusals';
import { RefusalError } from '@/lib/refusal';
import type { ComparisonRecipe } from './comparison-recipe';

const MAX_RECIPE_BYTES = 1_000_000;
const COMPARISON_SCOPES: Readonly<Record<ComparisonRecipe['options']['scope'], true>> = {
  data: true,
  geometry: true,
  both: true,
};
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function isComparisonScope(value: unknown): value is ComparisonRecipe['options']['scope'] {
  return typeof value === 'string' && Object.hasOwn(COMPARISON_SCOPES, value);
}

function parseSelector(value: unknown): ModelSelector | null {
  if (!record(value) || !isModelSelector(value)) return null;
  if (value.kind === 'slot') {
    return keys(value, ['kind', 'slotId']) && value.slotId.length <= 1000
      ? { kind: 'slot', slotId: value.slotId }
      : null;
  }
  if (value.kind === 'filename') {
    return keys(value, ['kind', 'filename']) && value.filename.length <= 1000
      ? { kind: 'filename', filename: value.filename }
      : null;
  }
  return keys(value, ['kind', 'tagName']) && value.tagName.length <= 1000
    ? { kind: 'tagName', tagName: value.tagName }
    : null;
}

/** Strict boundary: reports and evidence cannot be mistaken for runnable configuration. */
export function validateComparisonRecipe(value: unknown): ComparisonRecipe {
  if (!record(value) || !keys(value, ['kind', 'version', 'id', 'name', 'base', 'head', 'options'])
    || value.kind !== 'ifc-lite-comparison-recipe' || value.version !== 1) {
    throw new RefusalError(featureRefusal('compareSetup.version'));
  }
  const base = parseSelector(value.base);
  const head = parseSelector(value.head);
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 200
    || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200
    || !base || !head) {
    throw new RefusalError(featureRefusal('compareSetup.selectors'));
  }
  const options = value.options;
  if (!record(options) || !keys(options, ['scope', 'excludedTypes', 'matchByContent', 'keyProperty'])
    || !isComparisonScope(options.scope)
    || typeof options.matchByContent !== 'boolean'
    || !Array.isArray(options.excludedTypes) || options.excludedTypes.length > 1000
    || (options.keyProperty !== undefined && (typeof options.keyProperty !== 'string'
      || !options.keyProperty.trim() || options.keyProperty.length > 500))) {
    throw new RefusalError(featureRefusal('compareSetup.options'));
  }
  const excludedTypes: string[] = [];
  for (const item of options.excludedTypes) {
    if (typeof item !== 'string' || !item.trim() || item.length > 200) {
      throw new RefusalError(featureRefusal('compareSetup.options'));
    }
    excludedTypes.push(item);
  }
  return {
    kind: 'ifc-lite-comparison-recipe',
    version: 1,
    id: value.id,
    name: value.name,
    base,
    head,
    options: {
      scope: options.scope,
      excludedTypes,
      matchByContent: options.matchByContent,
      ...(options.keyProperty !== undefined ? { keyProperty: options.keyProperty } : {}),
    },
  };
}

export function readComparisonRecipe(text: string): ComparisonRecipe {
  if (new TextEncoder().encode(text).byteLength > MAX_RECIPE_BYTES) throw new RefusalError(featureRefusal('compareSetup.tooLarge'));
  let value: unknown;
  try { value = JSON.parse(text); } catch (error) {
    console.warn('[Compare] Setup file is not JSON', error);
    throw new RefusalError(featureRefusal('compareSetup.notJson'));
  }
  return validateComparisonRecipe(value);
}

export function serializeComparisonRecipe(recipe: ComparisonRecipe): string {
  return JSON.stringify(validateComparisonRecipe(recipe), null, 2);
}
