/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Passive status-bar readout for the active Model workspace (#6232, WP2):
 * names the storey new geometry lands on ONLY while Model mode is open.
 * Entering/leaving Model mode lives solely in the persistent top-strip
 * Model toggle (#9296) and the `M` shortcut, so the status bar stays
 * strictly passive telemetry with zero duplicate mode launchers.
 */

import { Suspense } from 'react';
import { isFeatureEnabled } from '@/lib/features';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';

const StatusBarWorkspaceChipBody = lazyChunk(() =>
  import('./StatusBarWorkspaceChipBody').then((m) => ({ default: m.StatusBarWorkspaceChipBody })),
);

export function StatusBarWorkspaceChip() {
  const hasModel = useViewerStore((s) => s.models.size > 0);
  const canEdit = useViewerStore((s) => s.canCollabEdit());
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  if (!active || !hasModel || !canEdit || !isFeatureEnabled('edit.model')) return null;

  return (
    <Suspense fallback={null}>
      <StatusBarWorkspaceChipBody />
    </Suspense>
  );
}
