/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light conditional hosts mounted by `ViewerLayout` so optional modals,
 * context menus, guided tours, and the Model workspace rail stay out of the
 * cold startup bundle until activated.
 */

import { Suspense, useLayoutEffect } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { useTourStore } from '@/lib/tours/tour-store';
import { useViewerStore } from '@/store';

const EntityContextMenu = lazyChunk(() =>
  import('./EntityContextMenu').then((m) => ({ default: m.EntityContextMenu })),
);
const AnonymizedExportDialog = lazyChunk(() =>
  import('./anonymized-export/AnonymizedExportDialog').then((m) => ({ default: m.AnonymizedExportDialog })),
);
const TourHost = lazyChunk(() =>
  import('@/components/tours/TourHost').then((m) => ({ default: m.TourHost })),
);
const SearchModal = lazyChunk(() =>
  import('./SearchModal').then((m) => ({ default: m.SearchModal })),
);
const ModelToolRail = lazyChunk(() =>
  import('./model/ModelToolRail').then((m) => ({ default: m.ModelToolRail })),
);

export function EntityContextMenuHost() {
  const mounted = useLatch(useViewerStore((s) => s.contextMenu.isOpen));
  if (!mounted) return null;
  return <Suspense fallback={null}><EntityContextMenu /></Suspense>;
}

export function AnonymizedExportDialogHost() {
  const mounted = useLatch(useViewerStore((s) => s.anonymizedExportRequested));
  if (!mounted) return null;
  return <Suspense fallback={null}><AnonymizedExportDialog surface="context_menu" /></Suspense>;
}

export function TourHostLazy() {
  const active = useTourStore((s) => s.status !== 'idle' && s.tourId !== null);
  if (!active) return null;
  return <Suspense fallback={null}><TourHost /></Suspense>;
}

export function SearchModalHost() {
  const mounted = useLatch(useViewerStore((s) => s.searchModalOpen));

  useLayoutEffect(() => {
    if (mounted) return;
    return registerKeyboardCommand('search.openAdvanced', () => {
      const state = useViewerStore.getState();
      state.setSearchModalTab('search');
      state.setSearchModalOpen(true);
    }, { allowInTextEntry: true });
  }, [mounted]);

  if (!mounted) return null;
  return <Suspense fallback={null}><SearchModal /></Suspense>;
}

export function ModelToolRailHost() {
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  if (!active) return null;
  return <Suspense fallback={null}><ModelToolRail /></Suspense>;
}
