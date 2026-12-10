/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isFeatureEnabled } from '@/lib/features';
import type { ExportDialogComponent } from './toolbar/export-commands';
import { createLazyExportDialog } from './toolbar/lazy-export-dialog';

const LazyRenderVideoExportDialog = createLazyExportDialog(() =>
  import('./RenderStillExportDialog').then((module) => ({ default: module.RenderVideoExportDialog })),
);

export const RenderVideoExportCommand: ExportDialogComponent = (props) => {
  if (!isFeatureEnabled('export.files') || !isFeatureEnabled('view.render')) return null;
  return <LazyRenderVideoExportDialog {...props} />;
};
