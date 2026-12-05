/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Add a path from a separate diagnostic probe to the native DataCloneError
 * (#12460, #12461). The probe need not follow the engine's traversal order.
 */
export function cloneOverlay<T>(value: T, path = 'overlay'): T {
  try {
    return structuredClone(value);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'DataCloneError') {
      const refused = refusedPath(value, path, new Set()).path;
      try {
        Object.defineProperty(error, 'message', {
          configurable: true,
          value: `${error.message} (IFC overlay value at ${refused})`,
        });
      } catch {
        // swallow-ok: a non-extensible exception still needs to propagate unchanged.
      }
    }
    throw error;
  }
}

function clones(value: unknown): boolean {
  try { structuredClone(value); return true; }
  catch { return false; } // swallow-ok: probe only; cloneOverlay rethrows the original error.
}

function refusedPath(value: unknown, path: string, seen: Set<object>): { path: string; foundLeaf: boolean } {
  if (!value || typeof value !== 'object') return { path, foundLeaf: true };
  seen.add(value);
  let fallback: string | undefined;
  try {
    for (const [key, child] of children(value)) {
      if (typeof child === 'object' && child !== null && seen.has(child)) continue;
      if (clones(child)) continue;
      const candidate = refusedPath(child, path + key(), seen);
      if (candidate.foundLeaf) return candidate;
      fallback ??= candidate.path;
    }
  } catch {
    // swallow-ok: a refused value such as a revoked proxy can fail inspection.
    // Treat its path as a result so a later sibling cannot hide it.
    return { path, foundLeaf: true };
  }
  return { path: fallback ?? path, foundLeaf: false };
}

/** Own properties first: WebKit also clones those on Maps, Sets and arrays. */
function* children(value: object): Generator<[() => string, unknown]> {
  for (const key of Object.keys(value)) yield [() => Array.isArray(value) ? `[${key}]` : `.${key}`, Reflect.get(value, key)];
  if (value instanceof Map) for (const [key, child] of value) yield [() => `.get(${JSON.stringify(key) ?? String(key)})`, child];
  else if (value instanceof Set) {
    let i = 0;
    for (const child of value) { const at = i++; yield [() => `.values()[${at}]`, child]; }
  }
}
