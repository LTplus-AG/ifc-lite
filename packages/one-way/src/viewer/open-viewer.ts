/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Viewer } from '../types/viewer.js';
import type { Stage } from './stage.js';

export async function openViewer(canvas: HTMLCanvasElement, options?: { notice?: boolean }): Promise<Viewer> {
  void canvas; void options;
  return notBuilt('createViewer');
}

/** All rules of the viewer on top of any picture. */
export function makeViewer(stage: Stage, options?: { notice?: boolean }): Viewer {
  void stage; void options;
  return notBuilt('createViewer');
}
