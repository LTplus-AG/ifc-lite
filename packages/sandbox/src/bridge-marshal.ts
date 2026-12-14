/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recursive JS -> QuickJS value marshaling with cycle/depth guards and
 * leak-safe orphan disposal (#1905).
 */

import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';

/**
 * Cycle/depth limits for `marshalValue` — protect the host renderer from a
 * sandboxed script that hands back a cyclic or pathologically deep object
 * graph. Values past the depth limit serialise to `null`.
 */
const MARSHAL_MAX_DEPTH = 64;

/**
 * Free a container handle that is being abandoned because marshalling threw.
 *
 * A handle created through the context is an *unmanaged* Lifetime —
 * `QuickJSContext.dispose()` does NOT free it. An orphaned handle therefore
 * keeps its JSObject on the runtime's `gc_obj_list`, and `JS_FreeRuntime`
 * asserts `list_empty(&rt->gc_obj_list)` — an emscripten `abort()` that kills
 * the WASM module for the rest of the document lifetime (#1905).
 *
 * The caller re-throws the original error afterwards: a failing `.dispose()`
 * here only means the handle is already dead, which is the outcome we wanted,
 * and it must not mask the real cause.
 */
function disposeOrphan(handle: QuickJSHandle): void {
  try {
    handle.dispose();
  } catch (err) {
    // Already-dead handle: the outcome we wanted. Surfaced rather than
    // swallowed, because a burst of these is the signature of the very
    // ownership bug this function exists to prevent.
    console.warn('[ifc-lite/sandbox] abandoned QuickJS handle could not be disposed', err);
  }
}

function isNumericTypedArray(value: unknown): value is ArrayLike<number> {
  if (!ArrayBuffer.isView(value)) return false;
  // The tag test rather than `instanceof` so a view from another realm
  // (a worker's structured clone) is classified the same as a local one.
  const viewTag = Object.prototype.toString.call(value);
  return (
    viewTag !== '[object DataView]' &&
    viewTag !== '[object BigInt64Array]' &&
    viewTag !== '[object BigUint64Array]'
  );
}

/** Recursively convert a native JS value to a QuickJS handle */
export function marshalValue(vm: QuickJSContext, value: unknown): QuickJSHandle {
  return marshalValueWithGuard(vm, value, 0, new WeakSet());
}

function marshalValueWithGuard(
  vm: QuickJSContext,
  value: unknown,
  depth: number,
  stack: WeakSet<object>,
): QuickJSHandle {
  if (value === null || value === undefined) return vm.null;
  if (typeof value === 'string') return vm.newString(value);
  if (typeof value === 'number') return vm.newNumber(value);
  if (typeof value === 'boolean') return value ? vm.true : vm.false;

  if (depth >= MARSHAL_MAX_DEPTH) return vm.null;
  if (typeof value !== 'object') return vm.null;

  // Cycle guard: only objects on the *current ancestor chain* count as a
  // cycle. Removing on exit means an acyclic graph that legitimately
  // shares a sub-object across siblings (e.g. `{ a: shared, b: shared }`)
  // still serialises both occurrences fully.
  const obj = value as object;
  if (stack.has(obj)) return vm.null;
  stack.add(obj);
  try {
    // A typed array's own enumerable properties are its numeric indices —
    // walking one with `Object.entries` (the generic-object branch below)
    // hands the script `{ "0": …, "1": … }` with no `.length`, not an array.
    // `bim.export.ifc()` returns exactly this shape once STEP output exceeds
    // V8's string-length limit and the SDK falls back to `Uint8Array` chunks
    // (see step-exporter.ts), so a script that works on small models silently
    // gets junk on large ones.
    //
    // Three view kinds are excluded and fall through to the generic branch,
    // which marshals them as their actual own-property shape:
    //  - `DataView`: a byte-range accessor, not a sequence of elements. It
    //    has no index keys to mangle, and `Array.from` reads its absent
    //    `length` as 0 and answers `[]` — "zero elements" instead of "not a
    //    sequence". The generic branch gives `{}`.
    //  - `BigInt64Array` / `BigUint64Array`: their elements are bigints,
    //    which this marshaller has no representation for and turns into
    //    `null`. As an array that reads back as `[null, null]` — correct
    //    `.length`, `Array.isArray` true, indistinguishable from a genuine
    //    array of nulls. `{ "0": null, "1": null }` loses exactly as much but
    //    cannot be mistaken for a sequence of numbers the script can use.
    let arrayLikeValue: unknown[] | undefined;
    if (isNumericTypedArray(value)) {
      try {
        arrayLikeValue = Array.from(value);
      } catch {
        // Every element read on a view whose `ArrayBuffer` has been detached
        // throws, `Array.from` included — and detaching is what transferring
        // the buffer to a worker does, i.e. the large-model export path this
        // branch was added for. Letting that escape would fail the entire
        // `bim.*` call over one value; degrade to the generic branch instead,
        // which yields `{}` (a detached view has no own keys) exactly as this
        // marshaller did before the typed-array branch existed.
        arrayLikeValue = undefined;
      }
    } else if (Array.isArray(value)) {
      arrayLikeValue = value;
    }
    if (arrayLikeValue) {
      const arr = vm.newArray();
      try {
        for (let i = 0; i < arrayLikeValue.length; i++) {
          const item = marshalValueWithGuard(vm, arrayLikeValue[i], depth + 1, stack);
          try {
            vm.setProp(arr, i, item);
          } finally {
            item.dispose();
          }
        }
      } catch (err) {
        disposeOrphan(arr);
        throw err;
      }
      return arr;
    }

    const out = vm.newObject();
    try {
      // Object.entries invokes getters, and a value in the graph may be a
      // revoked Proxy — both throw from host code we do not control.
      for (const [k, v] of Object.entries(obj)) {
        const handle = marshalValueWithGuard(vm, v, depth + 1, stack);
        try {
          vm.setProp(out, k, handle);
        } finally {
          handle.dispose();
        }
      }
    } catch (err) {
      disposeOrphan(out);
      throw err;
    }
    return out;
  } finally {
    stack.delete(obj);
  }
}
