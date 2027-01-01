/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Viewer } from './types/viewer.js';
import { openViewer } from './viewer/open-viewer.js';

/** Ready to use: turning, moving and zooming with mouse and touch, and following the size of the canvas. Turning isn't a click.
 *  If something is missing, in the wrong place or couldn't be compared, the viewer says so in the picture. `notice: false` turns that off; then show `problems` yourself. */
export function createViewer(canvas: HTMLCanvasElement, options?: { notice?: boolean }): Promise<Viewer> {
  return openViewer(canvas, options);
}

export type { Camera, Hit, Shown, Viewer } from './types/viewer.js';
