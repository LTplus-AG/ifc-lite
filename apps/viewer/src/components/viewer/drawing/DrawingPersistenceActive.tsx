/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Active 2D drawing persistence bridge, lazy-mounted by `DrawingRuntimeHost`
 * once a model is present or the drawing/section surface opens.
 */

import { useDrawing2DPersistence } from '@/hooks/useDrawing2DPersistence';
import { useDrawingMarkupRestoreOnLoad } from '@/hooks/useDrawingMarkupRestoreOnLoad';

export function DrawingPersistenceActive(): null {
  useDrawing2DPersistence();
  useDrawingMarkupRestoreOnLoad();
  return null;
}
