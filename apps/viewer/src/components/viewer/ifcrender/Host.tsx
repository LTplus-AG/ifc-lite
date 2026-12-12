/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { isIfcRenderEnabled } from '@/lib/ifcrender/availability';
import { useRenderDialog } from '@/lib/ifcrender/launch';

const Studio = lazyChunk(() => import('./Studio'));

export function IfcRenderHost() {
  const open = useRenderDialog(s => s.open);
  const mounted = useLatch(open);
  return mounted && isIfcRenderEnabled() ? <Suspense fallback={null}><Studio /></Suspense> : null;
}
