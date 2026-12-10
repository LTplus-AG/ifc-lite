/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createLazyExportDialog } from './toolbar/lazy-export-dialog';

export const RenderVideoExportCommand = createLazyExportDialog(() =>
  import('./RenderStillExportDialog').then((module) => ({ default: module.RenderVideoExportDialog })),
);
