/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recognise a JS/CSS chunk that failed to load, as opposed to a crash inside a
 * chunk that loaded fine. A leaf, so ./chunk-version-skew.ts can import
 * ./stale-deployment.ts (which also reads it) without a cycle.
 */

/** Vite's wording for arm 1. The only rejection reason it constructs itself. */
const CSS_PRELOAD_FAILURE = /unable to preload css for /i;

/**
 * How each engine words a failed dynamic import. Chromium and Gecko say
 * "Failed to fetch dynamically imported module" / "error loading dynamically
 * imported module"; WebKit says "Importing a module script failed."
 *
 * The `module script` arm covers the OTHER shape a rotated chunk takes: a host
 * that answers a missing asset with its SPA fallback rather than a 404 serves
 * `index.html`, and the browser rejects it as "Failed to load module script:
 * Expected a JavaScript module script but the server responded with a MIME type
 * of text/html". Same skew, no 404 anywhere. ifclite.com does return a real 404
 * for `/assets/*`, but the recovery should not depend on that staying true.
 * WebKit words that one "'text/html' is not a valid JavaScript MIME type".
 *
 * Checked against `import()` itself in Chromium 159, Firefox 159 and WebKit 27.2:
 * an HTTP error, a cut connection and a wrong MIME type, on the module or on one
 * it imports, always read like this. A module that arrived and then threw, did
 * not parse or lacks an export rejects with its own error instead (#14702).
 */
const MODULE_LOAD_FAILURE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script|is not a valid javascript mime type/i;

/**
 * Anchored at both ends for PostHog fingerprinting (`chunk_load_failed`):
 * covers Safari, Chrome, Firefox and wrong-MIME script responses, and excludes
 * CSS preload failures, other TypeErrors, application wrappers and unrelated
 * messages quoting the text.
 */
const VALID_SCRIPT_URL = new RegExp(
  '^(?:[Hh][Tt][Tt][Pp][Ss]?://(?:[A-Za-z0-9.-]+|\\[[0-9A-Fa-f:.]+\\])(?::[0-9]{1,5})?(?:/[^\\s\\p{C}\\p{Default_Ignorable_Code_Point}]*)?|/[^\\s\\p{C}\\p{Default_Ignorable_Code_Point}]*)$',
  'u',
);
const JOINED_SCRIPT_URL = /,(?:https?:|\/\/)/i;
const MIME_TOKEN = '(?:"[^"\\r\\n]{0,64}"|\'[^\'\\r\\n]{0,64}\'|[A-Za-z0-9_.+-]+/[A-Za-z0-9_.+-]+)';
const SCRIPT_LOAD_FAILURE = new RegExp(
  `^(TypeError:[ \\t]*)?(?:` +
    `failed to fetch dynamically imported module(?::[ \\t]*(\\S+))?|` +
    `error loading dynamically imported module(?::[ \\t]*(\\S+))?|` +
    `importing a module script failed\\.|` +
    `failed to load module script:[ \\t]*expected a javascript(?:-or-wasm)? module script but the server responded with a mime type of ${MIME_TOKEN}(?:\\.[ \\t]*strict mime type checking is enforced for module scripts per html spec)?\\.?|` +
    `${MIME_TOKEN} is not a valid javascript mime type(?:[ \\t]+for module script[ \\t]+(?:'([^'\\s]+)'|"([^"\\s]+)"|([^'"\\s]+?)))?\\.?` +
  `)$`,
  'i',
);

/** Pull a message out of whatever was thrown, without assuming an Error. */
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  const m = (err as { message?: unknown } | null)?.message;
  return typeof m === 'string' ? m : '';
}

/** True when `err` is specifically a failed browser script import (not CSS, a wrapper, or another TypeError). */
export function isScriptLoadFailure(
  err: unknown,
  meta?: { type?: unknown; synthetic?: boolean },
): boolean {
  const match = SCRIPT_LOAD_FAILURE.exec(messageOf(err));
  if (!match) return false;
  const url = match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6];
  if (url && (!VALID_SCRIPT_URL.test(url) || JOINED_SCRIPT_URL.test(url))) return false;
  const hasPrefix = match[1] !== undefined;
  const type = meta !== undefined
    ? (typeof meta.type === 'string' ? meta.type : undefined)
    : (err instanceof Error ? err.name : undefined);
  const isSyntheticError = type === 'Error' && meta?.synthetic === true;
  if (hasPrefix) {
    return type === undefined || isSyntheticError;
  }
  return type === undefined || type === 'TypeError' || isSyntheticError;
}

/**
 * True when this event came from Vite's CSS-preload arm, where suppressing the
 * re-throw cannot poison the resolved module (Vite still calls `baseModule()`).
 */
export function isCssPreloadFailure(payload: unknown): boolean {
  return CSS_PRELOAD_FAILURE.test(messageOf(payload));
}

/**
 * True when `err` is a chunk that failed to load, rather than a crash inside a
 * chunk that loaded fine.
 *
 * `ChunkErrorBoundary` wraps whole page subtrees, so it catches every render
 * error under them, not just a rejected `lazy()` import. Without this
 * distinction an ordinary component crash would tell the user their tab was out
 * of date and would be filed under the chunk-skew context in error tracking,
 * mis-grouping a real bug with an auto-recovered one. That is the same
 * mis-classification that made a failed maplibre import look like a dead GPU in
 * issue #1926, so it is worth not reintroducing one file over.
 */
export function isChunkLoadError(err: unknown): boolean {
  const message = messageOf(err);
  return MODULE_LOAD_FAILURE.test(message) || CSS_PRELOAD_FAILURE.test(message);
}
