/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `@ifc-lite/data/yield`: the event-loop yield helpers without the package
 * barrel, for packages that otherwise never load `@ifc-lite/data` at runtime
 * (spatial, renderer, drawing-2d) and should not pull its schema tables in.
 */
export { yieldForPaint, yieldToEventLoop, yieldToTask, yieldToTimer } from './yield-to-event-loop.js';
