/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The text of a `{ literal }` value: text whatever it looks like (`#12`, `.A.`, `*`, `$`), never a STEP token (#9876). */
export function literalText(value: unknown): string | undefined {
  return value && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string' ? value.literal : undefined;
}

/** The text of a `{ literal }` value in a wrapper that a reader of `{ literal }` leaves alone. */
class SealedText {
  constructor(readonly text: string) {}
}

/** Put a `{ literal }` value into its wrapper; anything else stays as it is. */
export function sealMark(value: unknown): unknown {
  const text = literalText(value);
  return text === undefined ? value : new SealedText(text);
}

/** The attributes of an `IfcRoot` that only hold text. */
const TEXT_ATTRIBUTES = new Set(['GlobalId', 'Name', 'Description']);

/** Mark an edit by attribute name as text where a reader would take it for a token or strip its quotes (`$` still clears). */
export function sealNamedText(attribute: string, value: unknown): unknown {
  return typeof value === 'string' && TEXT_ATTRIBUTES.has(attribute) && value !== '$' && /^\s*[#$*.']/.test(value)
    ? new SealedText(value)
    : value;
}

/** Take a value out of the wrapper of {@link sealMark} again. */
export function unsealMark(value: unknown): unknown {
  return value instanceof SealedText ? { literal: value.text } : value;
}

/** Coerce one authored STEP attribute to the scalar shape used by queries. */
export function authoredValue(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const text = literalText(value);
  if (text !== undefined) return text;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const wrapper = value as { real?: number; typed?: { value?: string | number | boolean } };
    if (typeof wrapper.real === 'number') return wrapper.real;
    if (wrapper.typed?.value !== undefined) return wrapper.typed.value;
    return undefined;
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '$' || trimmed === '*' || trimmed === '.U.' || trimmed === '.X.') return undefined;
  if (trimmed === '.T.') return true;
  if (trimmed === '.F.') return false;
  if (trimmed.startsWith('#')) return trimmed;
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('.') && trimmed.endsWith('.')) return trimmed.slice(1, -1);
  return trimmed;
}
