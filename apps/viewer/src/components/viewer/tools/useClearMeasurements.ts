/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { useViewerStore, type ViewerState } from '@/store';

type Finished = Pick<ViewerState, 'measurements' | 'polylineMeasurements' | 'angleMeasurements' | 'radiusMeasurements'>;

/**
 * "Clear all" for measurements, the same from the toolbar, the panel and the chip: it clears
 * at once and offers Undo in the notice, instead of asking first in a dialog away from the button.
 */
export function useClearMeasurements(): () => void {
  const { t } = useTranslation();
  return useCallback(() => {
    const { measurements, polylineMeasurements, angleMeasurements, radiusMeasurements, models, clearMeasurements } = useViewerStore.getState();
    const cleared: Finished = { measurements, polylineMeasurements, angleMeasurements, radiusMeasurements };
    const count = Object.values(cleared).reduce((sum, list) => sum + list.length, 0);
    clearMeasurements();
    if (count === 0) return; // only a measurement in progress went
    toast.success(t('measure.cleared', { count }), {
      label: t('common.undo'),
      onClick: () => useViewerStore.setState((now) => ([...models.keys()].every((id) => now.models.has(id)) ? {
        // What was measured since stays; points of a model that is gone mean nothing any more.
        measurements: [...cleared.measurements, ...now.measurements],
        polylineMeasurements: [...cleared.polylineMeasurements, ...now.polylineMeasurements],
        angleMeasurements: [...cleared.angleMeasurements, ...now.angleMeasurements],
        radiusMeasurements: [...cleared.radiusMeasurements, ...now.radiusMeasurements],
      } : {})),
    });
  }, [t]);
}
