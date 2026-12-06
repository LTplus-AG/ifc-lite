/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light host for `EntityContextMenu`: stays dormant until the user opens
 * a context menu, keeping `EntityContextMenu`, `EntityContextMenuItems`,
 * Radix ContextMenu primitives, and `@ifc-lite/extensions` off the initial bundle.
 */

import { Suspense, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';

const EntityContextMenu = lazyChunk(() =>
  import('./EntityContextMenu').then((m) => ({ default: m.EntityContextMenu })),
);

export function EntityContextMenuHost() {
  const isOpen = useViewerStore((s) => s.contextMenu.isOpen);
  const [mounted, setMounted] = useState(false);
  if (isOpen && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <EntityContextMenu />
    </Suspense>
  );
}
