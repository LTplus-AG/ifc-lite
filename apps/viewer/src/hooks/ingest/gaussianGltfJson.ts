// SPDX-License-Identifier: MPL-2.0

// Shared by the glTF splat reader (`gaussianGltf`, `gaussianGltfNodes`): JSON-shape helpers and its refusal type.

import { GltfSplatError, gltfShownParam, type GltfSplatFailureCode, type GltfSplatFailureParams } from './gaussianGltfFailure.js';

export { GltfSplatError, gltfShownParam };
export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** A refusal with a user-facing reason and structured code; `probeGltfSplat` turns it into an invalid admission. */
export function refuse(code: GltfSplatFailureCode, params?: GltfSplatFailureParams): never {
  throw new GltfSplatError(code, params);
}
/** A glTF list of a splat file: missing (or null, as common loaders treat it) is empty; any other non-array is refused. */
export function array(value: unknown, what: string, code: GltfSplatFailureCode = 'malformedList'): unknown[] {
  if (value != null && !Array.isArray(value)) refuse(code, code === 'malformedList' ? { list: what } : undefined);
  return list(value);
}
