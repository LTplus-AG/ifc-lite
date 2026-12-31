/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One-time "the toolbar changed" line under the ribbon. Same contract as
 * `TourInvite`: never a modal, one sentence, one tour link, one way out,
 * and gone forever once dismissed or once the ribbon tour is completed.
 *
 * It also stays out of the way while a walkthrough is running - the tour
 * spotlight owns the screen at that point.
 *
 * "The toolbar changed" only means something to someone who saw the old
 * one, so a first-time visitor never gets it (#5840): the first-run card is
 * the one message on their first screen. See `isReturningVisitor`.
 */

import { PlainButton } from '@/components/ui/plain-button';
import { useMemo, useRef, useState } from 'react';
import { PanelTop, X } from 'lucide-react';
import { isRibbonTourAvailable, RIBBON_TOUR_VERSION, startTourLazy } from '@/lib/tours/tour-meta';
import { dismissNotice, isNoticeDismissed, isTourCompleted } from '@/lib/tours/storage';
import { trackUiEvent } from '@/lib/analytics';
import type { OnboardingAction } from '@/lib/analytics-ui-events';
import { useTourStore } from '@/lib/tours/tour-store';
import { useViewerStore } from '@/store';
import { getRecentFiles } from '@/lib/recent-files';
import { useTranslation } from '@/i18n';

const NOTICE_ID = 'ribbon-default';

/** Whether this browser was already using the viewer when it first rendered
 *  the ribbon: `returning` or `new`, decided once and then remembered. */
export const RIBBON_NOTICE_AUDIENCE_KEY = 'ifc-lite:ribbon-notice-audience';

/**
 * True for a visitor who used the viewer before the ribbon became the
 * default. The evidence is recent-file history that already exists the first
 * time the ribbon renders here; the verdict is stored at that moment, so a
 * brand-new visitor who then opens files does not turn into a "returning"
 * one on the next visit and get told about a toolbar they never saw.
 */
function isReturningVisitor(): boolean {
  try {
    const stored = localStorage.getItem(RIBBON_NOTICE_AUDIENCE_KEY);
    if (stored !== null) return stored === 'returning';
    const returning = getRecentFiles().length > 0;
    localStorage.setItem(RIBBON_NOTICE_AUDIENCE_KEY, returning ? 'returning' : 'new');
    return returning;
  } catch (err) {
    // Locked storage: no history can be read, so this is indistinguishable
    // from a first visit and the notice stays hidden.
    console.warn('[toolbar-style] could not read visit history; hiding the switch notice', err);
    return false;
  }
}

export function RibbonSwitchNotice() {
  const { t } = useTranslation();
  // `startTour` refuses to run on mobile. Offering "Show me what moved" there
  // would retire the notice on click and then show nothing, so the invitation
  // is only rendered where it can be honoured.
  const isMobile = useViewerStore((s) => s.isMobile);
  const tourStatus = useTourStore((s) => s.status);
  const [dismissed, setDismissed] = useState(
    () => isNoticeDismissed(NOTICE_ID) || !isReturningVisitor(),
  );
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const dismissedRef = useRef(dismissed);
  // Re-read only when a tour ends, so finishing the ribbon tour retires the
  // notice without re-reading localStorage on every ribbon render.
  const tourDone = useMemo(() => {
    return isTourCompleted('ribbon', RIBBON_TOUR_VERSION);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tourStatus is the change key: completion is read from localStorage, which changes when a tour ends
  }, [tourStatus]);

  if (dismissed || tourDone || tourStatus !== 'idle') return null;

  const close = (action: OnboardingAction) => {
    dismissedRef.current = true;
    trackUiEvent('onboarding_surface', { surface: 'ribbon_notice', action });
    dismissNotice(NOTICE_ID);
    setDismissed(true);
  };

  const handleStartTour = () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    void startTourLazy('ribbon', 'invite').then((started) => {
      startingRef.current = false;
      setStarting(false);
      if (started && !dismissedRef.current) close('start_tour');
    });
  };

  return (
    <div className="flex items-center gap-2 border-t border-primary/25 bg-primary/5 px-3 py-1 text-2xs text-muted-foreground">
      <PanelTop className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 truncate text-foreground/80">
        {t('ribbon.notice.message')}
      </span>
      {!isMobile && isRibbonTourAvailable() && (
        <>
          <PlainButton
            disabled={starting}
            className="shrink-0 font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
            onClick={handleStartTour}
          >
            {t('ribbon.notice.showTour')}
          </PlainButton>
          <span aria-hidden="true" className="text-muted-foreground/40">|</span>
        </>
      )}
      <div className="flex-1" />
      <PlainButton
        aria-label={t('ribbon.notice.dismissAriaLabel')}
        className="shrink-0 rounded p-0.5 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground"
        onClick={() => close('dismiss')}
      >
        <X className="h-3 w-3" />
      </PlainButton>
    </div>
  );
}
