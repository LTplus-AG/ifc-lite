/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A trampoline for the IDS adapter. Vite writes a preload list of every chunk
 * a lazy import needs next to the `import()` that loads it; the IDS validator
 * needs much of the viewer, so that list is several kilobytes. Here it sits in this
 * small lazy chunk instead of the eager backend chunk.
 */

export const loadIdsAdapter = () => import('./ids-adapter.js');
