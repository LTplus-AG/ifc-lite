/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-panel tour launcher for the panel chrome bar. Renders nothing unless a
 * registered tour teaches this panel AND the user has not completed it at
 * its current version - invisible chrome for finished users, resurfacing
 * only when a tour's content version bumps. Styled to the chrome-bar button
 * vocabulary (h-5, data-chrome-btn / data-no-drag).
 */

import { GraduationCap } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/i18n';
import { getPanelToursMeta } from '@/lib/tours/panel-tour-meta';
import { isTourCompleted } from '@/lib/tours/storage';
import { isTourIdAvailable } from '@/lib/tours/tour-availability';
import type { WorkspacePanelId } from '@/lib/panels/registry';

export function PanelTourButton({ panelId }: { panelId: WorkspacePanelId }) {
  const { t } = useTranslation();
  const tour = getPanelToursMeta(panelId).find((entry) => isTourIdAvailable(entry.id));
  if (!tour || isTourCompleted(tour.id, tour.version)) return null;
  const title = t(tour.titleKey);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-chrome-btn
          data-no-drag
          aria-label={t('tours.panelTourButton.startAriaLabel', { title })}
          onClick={() => {
            void import('@/lib/tours/controller')
              .then(({ startTour }) => startTour(tour.id, 'panel'))
              .catch((err: unknown) => console.warn('[tours] failed to start panel tour:', err));
          }}
          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <GraduationCap className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{t('tours.panelTourButton.tooltip', { title, count: tour.minutes })}</TooltipContent>
    </Tooltip>
  );
}
