/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `globalThis` as the target of this package's host broadcasts
 * (`WASM_ASSET_UNAVAILABLE_EVENT`, `WASM_RUNTIME_UNRECOVERABLE_EVENT`), or null
 * when this realm cannot raise them. A broadcast needs both `dispatchEvent`
 * and `CustomEvent`; a non-DOM host such as Node (CLI, MCP) lacks one or both
 * and gets no broadcast. The DOM typings declare both unconditionally, so the
 * two `typeof` reads are what establish them here.
 */
export function hostEventTarget(): Pick<typeof globalThis, 'dispatchEvent'> | null {
  return typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function'
    ? globalThis
    : null;
}
