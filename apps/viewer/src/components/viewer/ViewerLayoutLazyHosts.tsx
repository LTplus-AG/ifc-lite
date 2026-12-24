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
import { KEYBOARD_PRIORITY, registerKeyboardBinding, registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { useTourStore } from '@/lib/tours/tour-store';
import { useViewerStore } from '@/store';
import { loadBuiltinCommands } from '@/lib/commands/modeling/lazy-edit-commands';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { useExportChangesWarnings } from './export-changes-warnings-store';

const EntityContextMenu = lazyChunk(() =>
  Promise.all([import('./EntityContextMenu'), ensureMutationAuthoringRuntime()]).then(([m]) => ({ default: m.EntityContextMenu })),
);
const AnonymizedExportDialog = lazyChunk(() =>
  import('./anonymized-export/AnonymizedExportDialog').then((m) => ({ default: m.AnonymizedExportDialog })),
);
const ExportChangesWarnings = lazyChunk(() =>
  import('./ExportChangesWarnings').then((m) => ({ default: m.ExportChangesWarnings })),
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

function PendingEntityContextMenu() {
  // This commits only while Suspense is showing its fallback. Radix takes
  // over Escape as soon as the real menu commits.
  useLayoutEffect(() => registerKeyboardBinding({
    id: 'entityContextMenu.cancelPending',
    when: 'overlay',
    keys: [{ key: 'escape' }],
    layer: 'popover',
    ignoreModifiers: true,
    allowInTextEntry: true,
    active: () => useViewerStore.getState().contextMenu.isOpen,
    run: () => { useViewerStore.getState().closeContextMenu(); },
  }), []);
  return null;
}

export function EntityContextMenuHost() {
  const isOpen = useViewerStore((s) => s.contextMenu.isOpen);
  const mounted = useLatch(isOpen);

  // Scene motion invalidates the anchor even while the menu is downloading.
  // Radix handles normal dismissal once mounted, including submenu scroll.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const { closeContextMenu } = useViewerStore.getState();
    const handleWheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
      closeContextMenu();
    };
    window.addEventListener('resize', closeContextMenu);
    window.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      window.removeEventListener('resize', closeContextMenu);
      window.removeEventListener('wheel', handleWheel);
    };
  }, [isOpen]);

  if (!mounted) return null;
  return <Suspense fallback={<PendingEntityContextMenu />}><EntityContextMenu /></Suspense>;
}

export function AnonymizedExportDialogHost() {
  const mounted = useLatch(useViewerStore((s) => s.anonymizedExportRequested));
  if (!mounted) return null;
  return <Suspense fallback={null}><AnonymizedExportDialog surface="context_menu" /></Suspense>;
}

/** Here, not beside the button: the panel that started the export can be closed before it is finished (#14871). */
export function ExportChangesWarningsHost() {
  const mounted = useLatch(useExportChangesWarnings((s) => s.files.length > 0));
  if (!mounted) return null;
  return <Suspense fallback={null}><ExportChangesWarnings /></Suspense>;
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

  // Own the toggle and dismissal until SearchModal and its Dialog commit.
  useLayoutEffect(() => {
    if (ready) return;
    const removeToggle = registerKeyboardCommand('search.openAdvanced', () => {
      const state = useViewerStore.getState();
      if (state.searchModalOpen) state.setSearchModalOpen(false);
      else {
        state.setSearchModalTab('search');
        state.setSearchModalOpen(true);
      }
    }, { allowInTextEntry: true });
    const removeEscape = registerKeyboardCommand('ui.closeOverlay', () => {
      useViewerStore.getState().setSearchModalOpen(false);
    }, {
      active: () => useViewerStore.getState().searchModalOpen,
      priority: KEYBOARD_PRIORITY.activeOverlay,
      allowInTextEntry: true,
      ignoreModifiers: true,
    });
    return () => { removeToggle(); removeEscape(); };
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
