/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type Drawing2DHeavy = typeof import('./drawing-2d-heavy');

let runtime: Promise<Drawing2DHeavy> | undefined;

/**
 * Load the section generator and DXF reader on first use. The `import()`
 * lives here because members of the `drawing-shared` chunk group (dxfIngest)
 * must not hold one; `drawing-2d-heavy.ts` narrows what the lazy chunk keeps.
 * The promise is kept, so a warm caller waits one microtask. A failed load is
 * dropped so a later call runs `import()` again; a stale deploy is handled by
 * the app's preload-error reload.
 */
export function loadDrawing2DHeavy(): Promise<Drawing2DHeavy> {
  runtime ??= import('./drawing-2d-heavy').catch((err: unknown) => {
    runtime = undefined;
    throw err;
  });
  return runtime;
}
