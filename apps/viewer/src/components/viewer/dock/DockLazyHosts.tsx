/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy hosts for detached floating panels and popped-out OS/PiP panel windows.
 * Neither renders anything on a normal boot until the user detaches or pops out
 * a panel.
 */

import { Suspense, useLayoutEffect, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { closeAllPanelWindows, getPanelWindowsSnapshot, subscribePanelWindows } from '@/services/panel-windows';

const FloatingPanelHost = lazyChunk(() =>
  import('./FloatingPanelHost').then((m) => ({ default: m.FloatingPanelHost })),
);

const PanelWindowHost = lazyChunk(() =>
  import('./PanelWindowHost').then((m) => ({ default: m.PanelWindowHost })),
);

export function FloatingPanelHostLazy() {
  const hasPanels = useViewerStore((s) => s.floatingPanels.length > 0);
  if (!hasPanels) return null;
  return (
    <Suspense fallback={null}>
      <FloatingPanelHost />
    </Suspense>
  );
}

export function PanelWindowHostLazy() {
  const hasWindows = useSyncExternalStore(
    subscribePanelWindows,
    () => getPanelWindowsSnapshot().length > 0,
    () => false,
  );
  const activated = useLatch(hasWindows);

  // Native windows open on the click, before the portal chunk can commit.
  useLayoutEffect(() => {
    window.addEventListener('beforeunload', closeAllPanelWindows);
    return () => {
      window.removeEventListener('beforeunload', closeAllPanelWindows);
      closeAllPanelWindows();
    };
  }, []);

  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <PanelWindowHost />
    </Suspense>
  );
}
