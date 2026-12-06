/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The active lens's scene effect, mounted once for the viewer's lifetime (#5877).
 *
 * Defers loading `useLens` (and `@ifc-lite/lens` / `@ifc-lite/rules`) until a
 * lens is first activated, then stays mounted for the rest of the session so
 * active lens colours and hides keep updating even after the Lens panel closes.
 */

import { Suspense, useState } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';

const LensRuntimeActive = lazyChunk(() =>
  import('./LensRuntimeActive').then((m) => ({ default: m.LensRuntimeActive })),
);

export function LensRuntimeHost() {
  const activeLensId = useViewerStore((s) => s.activeLensId);
  const [activated, setActivated] = useState(activeLensId !== null);
  if (activeLensId !== null && !activated) setActivated(true);
  if (!activated) return null;
  return (
    <Suspense fallback={null}>
      <LensRuntimeActive />
    </Suspense>
  );
}
