/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A trampoline for the saved-view runtime. Vite writes a preload list of
 * every chunk a lazy import needs next to the `import()` that loads it; the
 * runtime needs most of the viewer, so that list is several kilobytes. Here
 * it sits in this small lazy chunk instead of the eager bridge.
 */

export const loadHostViewRuntime = () => import('./host-view-runtime');
