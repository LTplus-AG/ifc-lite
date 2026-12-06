/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One human status line for a running Render mode session (#12386), shown in
 * the Render panel. Pure so the mapping from MuTracer's states is testable.
 */

import type { PhotorealStats } from './photoreal-types.js';

export type PhotorealStatusKey =
  | 'renderPanel.status.preparing'
  | 'renderPanel.status.previewing'
  | 'renderPanel.status.rendering'
  | 'renderPanel.status.denoising'
  | 'renderPanel.status.ready'
  | 'renderPanel.status.error';

export function photorealStatusKey(stats: PhotorealStats | null): PhotorealStatusKey {
  if (!stats) return 'renderPanel.status.preparing';
  if (stats.status === 'error') return 'renderPanel.status.error';
  switch (stats.status) {
    case 'previewing': return 'renderPanel.status.previewing';
    case 'finished': return 'renderPanel.status.ready';
    case 'denoising': return 'renderPanel.status.denoising';
    case 'converging': return 'renderPanel.status.rendering';
    default: return 'renderPanel.status.preparing';
  }
}
