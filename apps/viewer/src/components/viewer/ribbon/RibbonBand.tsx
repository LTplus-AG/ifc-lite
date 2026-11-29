/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ribbon's command band. Wider than the window (a long locale, a narrow
 * desktop), it scrolls sideways and says so: the edge that hides commands
 * fades (`[data-scroll-fade]`), and a button on that edge scrolls the next
 * commands in. The buttons show from CSS (`.ribbon-band-frame` in
 * `index.css`), so they follow the band's state without a render of their
 * own. Keyboard focus needs neither: the browser scrolls a focused command
 * into view, so the buttons stay out of the tab order.
 */

import { useCallback, useRef, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TabsContent } from '@/components/ui/tabs';
import { useScrollStrip } from '@/components/ui/use-scroll-strip';
import { useTranslation } from '@/i18n';

/** Scrolls the band one step (most of its width) toward `direction`. */
export function scrollRibbonBand(band: HTMLElement, direction: -1 | 1): void {
  band.scrollBy({ left: direction * Math.max(48, band.clientWidth * 0.8), behavior: 'smooth' });
}

const EDGE_BUTTON = 'absolute inset-y-0 hidden h-auto w-6 bg-panel text-muted-foreground hover:text-foreground';

export function RibbonBand({ value, ariaLabel, children }: { value: string; ariaLabel: string; children: ReactNode }) {
  const { t } = useTranslation();
  const band = useRef<HTMLDivElement | null>(null);
  const { setStrip, fade } = useScrollStrip<HTMLDivElement>(true, band);
  const scroll = useCallback((direction: -1 | 1) => { if (band.current) scrollRibbonBand(band.current, direction); }, []);
  return (
    <div className="ribbon-band-frame relative">
      <TabsContent
        ref={setStrip}
        value={value}
        aria-label={ariaLabel}
        data-scroll-strip=""
        data-scroll-fade={fade}
        className="shell-ribbon-band mt-0 overflow-x-auto overflow-y-hidden"
      >
        <div className="flex h-12 w-max min-w-full items-stretch px-1">{children}</div>
      </TabsContent>
      <Button type="button" variant="ghost" size="icon-sm" tabIndex={-1} data-ribbon-scroll="start" aria-label={t('ribbon.scrollStart')} title={t('ribbon.scrollStart')}
        onClick={() => scroll(-1)} className={`${EDGE_BUTTON} left-0 border-r border-border`}>
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" tabIndex={-1} data-ribbon-scroll="end" aria-label={t('ribbon.scrollEnd')} title={t('ribbon.scrollEnd')}
        onClick={() => scroll(1)} className={`${EDGE_BUTTON} right-0 border-l border-border`}>
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
