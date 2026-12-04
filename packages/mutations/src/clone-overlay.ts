/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A snapshot value the structured clone algorithm refused, with its path. */
export class OverlayCloneError extends Error {
  override readonly name = 'OverlayCloneError';
  constructor(readonly path: string, options: { cause: unknown }) {
    super(`IFC overlay value at ${path} cannot be structured-cloned`, options);
  }
}

/**
 * `structuredClone` for overlay state. A bare DataCloneError names nothing
 * (#12460, #12461), so the failure is rethrown with the path of the deepest
 * value this engine still refuses to clone.
 */
export function cloneOverlay<T>(value: T, path = 'overlay'): T {
  try {
    return structuredClone(value);
  } catch (error) {
    if ((error as { name?: unknown } | null)?.name !== 'DataCloneError') throw error;
    throw new OverlayCloneError(refusedPath(value, path, new Set()), { cause: error });
  }
}

function clones(value: unknown): boolean {
  try { structuredClone(value); return true; }
  catch { return false; } // swallow-ok: probe only; cloneOverlay rethrows the original error.
}

function refusedPath(value: unknown, path: string, seen: Set<object>): string {
  if (!value || typeof value !== 'object' || seen.has(value)) return path;
  seen.add(value);
  for (const [key, child] of children(value)) {
    if (!clones(child)) return refusedPath(child, path + key, seen);
  }
  return path;
}

function children(value: object): Array<[string, unknown]> {
  // Own properties first: WebKit also clones those on Maps, Sets and arrays.
  const own = Object.keys(value).map((key): [string, unknown] =>
    [Array.isArray(value) ? `[${key}]` : `.${key}`, Reflect.get(value, key)]);
  if (value instanceof Map) {
    return [...own, ...Array.from(value, ([key, child], i): Array<[string, unknown]> =>
      [[`.keys()[${i}]`, key], [`.get(${String(key)})`, child]]).flat()];
  }
  if (value instanceof Set) return [...own, ...Array.from(value, (child, i): [string, unknown] => [`.values()[${i}]`, child])];
  return own;
}
