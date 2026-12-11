/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { useViewerStore } from '@/store';
import { isFeatureEnabled } from '@/lib/features';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { lazyViewerRuntimeChunk } from '@/sdk/lazy-viewer-runtime';

// The dialog (and the flavor storage, import and diff code under it) loads on
// first open, not with the page (#9296 eager-JS headroom).
const FlavorDialog = lazyViewerRuntimeChunk(async () => ({
  default: (await import('./FlavorDialog')).FlavorDialog,
}));

/** One persistent destination, independent of desktop status-bar visibility (#8947). */
export function FlavorDialogHost() {
  const [open, setOpen] = useState(false);
  // Stays mounted after the first open so later closes keep their animation.
  const [mounted, setMounted] = useState(false);
  const requested = useViewerStore(state => state.flavorDialogRequested);
  const setRequested = useViewerStore(state => state.setFlavorDialogRequested);
  // Profiles are part of extensions; a host can switch them off (`lib/features`), and then no request opens the dialog.
  const offered = isFeatureEnabled('automate.extensions');
  if (requested && offered && !open) setOpen(true);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (requested && offered) setRequested(false);
  }, [requested, setRequested, offered]);
  if (!mounted || !offered) return null;
  return (
    <ChunkErrorBoundary label="Profiles">
      <FlavorDialog open={open} onClose={() => setOpen(false)} />
    </ChunkErrorBoundary>
  );
}
