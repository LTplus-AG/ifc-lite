/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light conditional hosts mounted by `ViewerLayout` so optional modals,
 * context menus, guided tours, and the Model workspace rail stay out of the
 * cold startup bundle until activated.
 */

import { Suspense, useCallback, useLayoutEffect, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { useTourStore } from '@/lib/tours/tour-store';
import { useViewerStore } from '@/store';
import { loadBuiltinCommands } from '@/lib/commands/modeling/lazy-edit-commands';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';

const EntityContextMenu = lazyChunk(() =>
  Promise.all([import('./EntityContextMenu'), ensureMutationAuthoringRuntime()]).then(([m]) => ({ default: m.EntityContextMenu })),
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
  Promise.all([import('./model/ModelToolRail'), loadBuiltinCommands()]).then(([m]) => ({ default: m.ModelToolRail })),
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

function NotifyMounted({ onMounted }: { onMounted: () => void }) {
  useLayoutEffect(onMounted, [onMounted]);
  return null;
}

export function SearchModalHost() {
  const mounted = useLatch(useViewerStore((s) => s.searchModalOpen));
  const [ready, setReady] = useState(false);
  const markReady = useCallback(() => setReady(true), []);

  // Keep the global Ctrl/Cmd+Shift+F toggle active until SearchModal itself
  // commits and registers its own global/modal bindings, avoiding a dead window
  // while the SearchModal chunk is downloading.
  useLayoutEffect(() => {
    if (ready) return;
    return registerKeyboardCommand('search.openAdvanced', () => {
      const state = useViewerStore.getState();
      if (state.searchModalOpen) state.setSearchModalOpen(false);
      else {
        state.setSearchModalTab('search');
        state.setSearchModalOpen(true);
      }
    }, { allowInTextEntry: true });
  }, [ready]);

  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <SearchModal />
      <NotifyMounted onMounted={markReady} />
    </Suspense>
  );
}

export function ModelToolRailHost() {
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  if (!active) return null;
  return <Suspense fallback={null}><ModelToolRail /></Suspense>;
}
