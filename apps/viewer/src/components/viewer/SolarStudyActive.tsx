/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSolarEnvironment, type SolarEnvironmentGeoref } from '@/hooks/useSolarEnvironment';
import { useSolarSweep } from '@/hooks/useSolarSweep';

import { SolarToolbar } from './solar/SolarToolbar';
import { useAnalysisHost } from '@/lib/solar-analysis/host';
import { lazyChunk } from '@/lib/lazy-chunk';
import { SolarChunkBoundary } from './SolarChunkBoundary';
import { useViewerStore } from '@/store';

const SolarMap = lazyChunk(() => import('./solar-analysis/SolarMap'));

export interface SolarStudyActiveProps {
  georef: SolarEnvironmentGeoref | null;
}

export function SolarStudyActive({ georef }: SolarStudyActiveProps) {
  useSolarEnvironment(georef);
  useSolarSweep();
  const requested = useAnalysisHost(s => s.requested);
  const ready = useViewerStore((s) => s.solarEnabled);
  const toolbar = ready ? (
    <div className="pointer-events-none absolute inset-x-2 top-12 z-20 flex justify-center">
      <SolarToolbar />
    </div>
  ) : null;
  return requested ? (
    <SolarChunkBoundary toolbar={toolbar}>
      <SolarMap toolbar={toolbar} />
    </SolarChunkBoundary>
  ) : toolbar;
}
