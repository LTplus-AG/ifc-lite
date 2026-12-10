/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Gate for `SelectEditScene` (`GizmoOverlay`, `TransformHandles`,
 * `WallEndpointOverlay`, `PushPullHandles`): every child requires
 * `editEnabled`, so keep the modeling/edit gizmo stack off boot until the user
 * enters edit mode.
 */

import { Suspense } from 'react';
import { useViewerStore } from '@/store';
import { lazyChunk } from '@/lib/lazy-chunk';
import { loadBuiltinCommands } from '@/lib/commands/modeling/lazy-edit-commands';

const SelectEditScene = lazyChunk(() =>
  Promise.all([
    import('@/components/viewer/tools/SelectEditScene'),
    loadBuiltinCommands(),
  ]).then(([m]) => ({ default: m.SelectEditScene })),
);

export function SelectEditSceneHost() {
  const editEnabled = useViewerStore((s) => s.editEnabled);
  if (!editEnabled) return null;
  return (
    <Suspense fallback={null}>
      <SelectEditScene />
    </Suspense>
  );
}
