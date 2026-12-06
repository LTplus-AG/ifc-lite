/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Trigger-less host for the entity context menu's "Export anonymized…" action.
 * Mounts the dialog chunk only once `anonymizedExportRequested` becomes true,
 * keeping `@ifc-lite/export` and the anonymization dialog off the boot path.
 */

import { Suspense, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';

const AnonymizedExportDialog = lazyChunk(() =>
  import('./AnonymizedExportDialog').then((m) => ({ default: m.AnonymizedExportDialog })),
);

export function AnonymizedExportDialogHost() {
  const requested = useViewerStore((s) => s.anonymizedExportRequested);
  const [mounted, setMounted] = useState(requested);
  if (requested && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <AnonymizedExportDialog surface="context_menu" />
    </Suspense>
  );
}
