/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy host for the standing ribbon `ExportChangesButton`. Keeps the review
 * dialog, archive bundler (`fflate`), and STEP/IFCX change exporters off boot
 * until a loaded model actually has pending unexported edits.
 */

import { Suspense, useEffect, useState } from 'react';
import type { ExportSurface } from '@/lib/analytics-export-events';
import { useChangedModels } from '@/hooks/useUnexportedChanges';
import { totalChangeCount } from '@/lib/export/model-changes';
import { lazyChunk } from '@/lib/lazy-chunk';

const ExportChangesButton = lazyChunk(() =>
  import('./ExportChangesButton').then((m) => ({ default: m.ExportChangesButton })),
);

export interface ExportChangesButtonHostProps {
  surface: ExportSurface;
  className?: string;
}

export function ExportChangesButtonHost({ surface, className }: ExportChangesButtonHostProps) {
  const totalCount = totalChangeCount(useChangedModels());
  const [activated, setActivated] = useState(totalCount > 0);

  useEffect(() => {
    if (totalCount > 0) setActivated(true);
  }, [totalCount]);

  if (!activated && totalCount === 0) return null;

  return (
    <Suspense fallback={null}>
      <ExportChangesButton surface={surface} className={className} />
    </Suspense>
  );
}
