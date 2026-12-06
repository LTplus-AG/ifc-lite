/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light wrappers for extension UI slots (`dock.*`, `toolbar.*`,
 * `keybindings`). While no extension has contributed to a slot (including while
 * the extension host runtime is deferred) these render nothing and keep
 * `@ifc-lite/extensions` (`parseWhen`, `evaluateWhen`, `acorn`),
 * `ExtensionDockBody`, and `WidgetRenderer` off the initial viewer bundle.
 */

import { Suspense } from 'react';
import type {
  DockContribution,
  KeybindingContribution,
  ResolvedToolbarContribution,
} from '@ifc-lite/extensions';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useSlotContributions } from '@/hooks/useSlotContributions';

const ExtensionDockHost = lazyChunk(() =>
  import('./ExtensionDockHost').then((m) => ({ default: m.ExtensionDockHost })),
);
const ExtensionKeyboardBindings = lazyChunk(() =>
  import('./ExtensionKeyboardBindings').then((m) => ({ default: m.ExtensionKeyboardBindings })),
);
const ExtensionToolbarSlot = lazyChunk(() =>
  import('./ExtensionToolbarSlot').then((m) => ({ default: m.ExtensionToolbarSlot })),
);

export function DeferredExtensionDockHost({
  slot,
  className,
}: {
  slot: DockContribution['slot'];
  className?: string;
}) {
  const contributions = useSlotContributions<DockContribution>(slot);
  if (contributions.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <ExtensionDockHost slot={slot} className={className} />
    </Suspense>
  );
}

export function DeferredExtensionKeyboardBindings() {
  const contributions = useSlotContributions<KeybindingContribution>('keybindings');
  if (contributions.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <ExtensionKeyboardBindings />
    </Suspense>
  );
}

export function DeferredExtensionToolbarSlot({
  slot,
}: {
  slot: 'toolbar.left' | 'toolbar.right' | 'toolbar.center';
}) {
  const contributions = useSlotContributions<ResolvedToolbarContribution>(slot);
  if (contributions.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <ExtensionToolbarSlot slot={slot} />
    </Suspense>
  );
}
