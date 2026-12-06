/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounts the advanced search modal once it is first opened, so its tabs, the
 * filter builder and the result list stay out of the startup chunks. Until
 * then this host owns the global Ctrl+Shift+F toggle the modal registers
 * itself while mounted, and the chunk is fetched when the browser is idle so
 * the first open does not wait for the network.
 */

import { Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { registerKeyboardCommand } from '@/lib/commands/dispatcher';
import { scheduleWhenIdle } from '@/lib/warm-runtime-gate';
import { useViewerStore } from '@/store';

const loadSearchModal = () => import('./SearchModal').then((m) => ({ default: m.SearchModal }));
const SearchModal = lazyChunk(loadSearchModal);

export function SearchModalHost() {
  const open = useViewerStore((s) => s.searchModalOpen);
  // Latched: once mounted the modal keeps its close animation and its own shortcut.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useLayoutEffect(() => {
    if (mounted) return;
    return registerKeyboardCommand('search.openAdvanced', () => {
      const state = useViewerStore.getState();
      state.setSearchModalTab('search');
      state.setSearchModalOpen(true);
    }, { allowInTextEntry: true });
  }, [mounted]);

  useEffect(() => {
    if (mounted) return;
    return scheduleWhenIdle(() => {
      loadSearchModal().catch((error: unknown) => console.warn('Search modal preload failed', error));
    });
  }, [mounted]);

  if (!mounted) return null;
  return <Suspense fallback={null}><SearchModal /></Suspense>;
}
