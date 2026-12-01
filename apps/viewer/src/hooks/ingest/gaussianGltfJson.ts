// SPDX-License-Identifier: MPL-2.0

// Shared by the glTF splat reader (`gaussianGltf`, `gaussianGltfNodes`): JSON-shape helpers and its refusal type.

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A JSON value for a refusal message without coercing it: an object's own toString may throw. */
export const shown = (value: unknown): string =>
  (typeof value === 'string' || typeof value === 'number' ? String(value) : `a value of type ${value === null ? 'null' : typeof value}`);
export const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** A refusal with a user-facing reason; `probeGltfSplat` turns it into an invalid admission. */
export class GltfSplatError extends Error {}
export function refuse(reason: string): never { throw new GltfSplatError(`glTF Gaussian splats: ${reason}`); }
/** A glTF list of a splat file: missing (or null, as common loaders treat it) is empty; any other non-array is refused. */
export function array(value: unknown, what: string): unknown[] {
  if (value != null && !Array.isArray(value)) refuse(`the ${what} list is malformed.`);
  return list(value);
}
