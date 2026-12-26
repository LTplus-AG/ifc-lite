/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light conditional hosts mounted by `ViewerLayout` so optional modals,
 * context menus, guided tours, and the Model workspace rail stay out of the
 * cold startup bundle until activated.
 */

import { Suspense, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ChunkHostContext, lazyChunk } from '@/lib/lazy-chunk';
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
  import('./SearchModal').then((m) => ({
    // Part of the chunk: what stands in for a missing one must not take the shortcuts over (#14702).
    default: ({ onMounted }: { onMounted: () => void }) => <><m.SearchModal /><NotifyMounted onMounted={onMounted} /></>,
  })),
);
const ModelToolRail = lazyChunk(() =>
  Promise.all([import('./model/ModelToolRail'), loadBuiltinCommands()]).then(([m]) => ({ default: m.ModelToolRail })),
);

/** Tells `chunk`, if it would not load, whether its menu or dialog is open. `close` must be stable. */
function ChunkHost({ chunk, open, close, children }: { chunk: unknown; open: boolean; close: () => void; children: ReactNode }) {
  const host = useMemo(() => ({ chunk, open, close }), [chunk, open, close]);
  return <ChunkHostContext.Provider value={host}>{children}</ChunkHostContext.Provider>;
}

const closeContextMenu = () => { useViewerStore.getState().closeContextMenu(); };
const closeAnonymizedExport = () => { useViewerStore.getState().setAnonymizedExportRequested(false); };
const closeSearchModal = () => { useViewerStore.getState().setSearchModalOpen(false); };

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
    run: closeContextMenu,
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
  return (
    <ChunkHost chunk={EntityContextMenu} open={isOpen} close={closeContextMenu}>
      <Suspense fallback={<PendingEntityContextMenu />}><EntityContextMenu /></Suspense>
    </ChunkHost>
  );
}

export function AnonymizedExportDialogHost() {
  const requested = useViewerStore((s) => s.anonymizedExportRequested);
  const mounted = useLatch(requested);
  if (!mounted) return null;
  return (
    <ChunkHost chunk={AnonymizedExportDialog} open={requested} close={closeAnonymizedExport}>
      <Suspense fallback={null}><AnonymizedExportDialog surface="context_menu" /></Suspense>
    </ChunkHost>
  );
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
  const isOpen = useViewerStore((s) => s.searchModalOpen);
  const mounted = useLatch(isOpen);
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
    const removeEscape = registerKeyboardCommand('ui.closeOverlay', closeSearchModal, {
      active: () => useViewerStore.getState().searchModalOpen,
      priority: KEYBOARD_PRIORITY.activeOverlay,
      allowInTextEntry: true,
      ignoreModifiers: true,
    });
    return () => { removeToggle(); removeEscape(); };
  }, [ready]);

  if (!mounted) return null;
  return (
    <ChunkHost chunk={SearchModal} open={isOpen} close={closeSearchModal}>
      <Suspense fallback={null}>
        <SearchModal onMounted={markReady} />
      </Suspense>
    </ChunkHost>
  );
}

export function ModelToolRailHost() {
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  if (!active) return null;
  return <Suspense fallback={null}><ModelToolRail /></Suspense>;
}
