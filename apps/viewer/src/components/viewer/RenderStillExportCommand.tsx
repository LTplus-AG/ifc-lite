/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import type { ExportSurface } from '@/lib/analytics-export-events';

const RenderStillExportDialog = lazyChunk(() =>
  import('./RenderStillExportDialog').then((module) => ({ default: module.RenderStillExportDialog })),
);

export function RenderStillExportCommand(props: { surface: ExportSurface; trigger?: React.ReactNode }) {
  return (
    <Suspense fallback={props.trigger ?? null}>
      <RenderStillExportDialog {...props} />
    </Suspense>
  );
}

const RenderVideoExportDialog = lazyChunk(() =>
  import('./RenderStillExportDialog').then((module) => ({ default: module.RenderVideoExportDialog })),
);

export function RenderVideoExportCommand(props: { surface: ExportSurface; trigger?: React.ReactNode }) {
  return (
    <Suspense fallback={props.trigger ?? null}>
      <RenderVideoExportDialog {...props} />
    </Suspense>
  );
}
