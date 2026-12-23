/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A row of controls that may be wider than its box. It scrolls sideways and
 * says so: the edge that hides controls fades (`[data-scroll-fade]`), and a
 * button on that edge scrolls the next ones in. The buttons show from CSS
 * (`.scroll-strip-frame` in `index.css`), so they follow the row's state
 * without a render of their own. Keyboard focus needs neither, so the buttons
 * stay out of the tab order: a focused control scrolls clear of them.
 *
 * The caller renders the scrolling element, so it can be a `TabsContent` (the
 * ribbon) or a plain `div`: spread the given props on it. Not a Radix `Slot`:
 * its ref changes on every render, and this ref sets state.
 */

import { useRef, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { IconButton } from './icon-button';
import { useScrollStrip, type ScrollFade } from './use-scroll-strip';

/** Brings a control focused from the keyboard clear of the edge buttons. The
 *  browser alone leaves a half-hidden one where it is. Not on a press: the
 *  control would move away under the pointer. */
function revealFocused(strip: HTMLElement | null, target: Element): void {
  if (!strip?.contains(target) || !target.matches(':focus-visible')) return;
  const edge = parseFloat(getComputedStyle(strip).scrollPaddingLeft) || 0;
  const box = strip.getBoundingClientRect();
  const { left, right } = target.getBoundingClientRect();
  if (left < box.left + edge) strip.scrollLeft -= box.left + edge - left;
  else if (right > box.right - edge) strip.scrollLeft += right - (box.right - edge);
}

const EDGE_BUTTON = 'absolute inset-y-0 hidden h-auto w-6 bg-panel text-muted-foreground hover:text-foreground';

interface ScrollStripProps {
  ref: (node: HTMLDivElement | null) => void;
  'data-scroll-strip': string;
  'data-scroll-fade': ScrollFade;
}

export function ScrollStrip({ children }: { children: (strip: ScrollStripProps) => ReactNode }) {
  const { t } = useTranslation();
  const strip = useRef<HTMLDivElement | null>(null);
  const { setStrip, fade } = useScrollStrip<HTMLDivElement>(true, strip);
  /** One step is most of the strip's width. */
  const scroll = (direction: -1 | 1) => {
    const node = strip.current;
    node?.scrollBy({ left: direction * Math.max(48, node.clientWidth * 0.8), behavior: 'smooth' });
  };
  return (
    <div className="scroll-strip-frame relative" onFocus={(event) => revealFocused(strip.current, event.target)}>
      {children({ ref: setStrip, 'data-scroll-strip': '', 'data-scroll-fade': fade })}
      <IconButton size="icon-sm" tabIndex={-1} data-scroll-button="start" label={t('ribbon.scrollStart')}
        onClick={() => scroll(-1)} className={`${EDGE_BUTTON} left-0 border-r border-border`}>
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </IconButton>
      <IconButton size="icon-sm" tabIndex={-1} data-scroll-button="end" label={t('ribbon.scrollEnd')}
        onClick={() => scroll(1)} className={`${EDGE_BUTTON} right-0 border-l border-border`}>
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </IconButton>
    </div>
  );
}
