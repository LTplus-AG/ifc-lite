/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Anchor resolution for tour steps.
 *
 * The sidebar is single-tenant, so an anchor inside an inactive panel does
 * not exist in the DOM yet - the retry loop is what distinguishes "panel is
 * still mounting after prepare()" from real rot. Panels living in another OS
 * window (pop-out) are re-docked first: a main-document overlay cannot
 * spotlight another window. A step's panel that is closed (the user skipped
 * the tour's own "open the panel" step, or closed it mid-tour) is opened in
 * its home region, so one skip no longer breaks every later step (#5608).
 */

import { preloadDeferredPanel } from '@/lib/panels/deferred-panel-modules';
import { anchorSelector } from './anchors';
import type { TourBrokenReason, TourStep, ViewerStoreApi } from './types';

const RESOLVE_TIMEOUT_MS = 2000;

export interface AnchorResolution {
  el: HTMLElement | null;
  reason?: TourBrokenReason;
  /** The engine re-docked a floating / popped-out panel to reach the anchor. */
  redocked: boolean;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** The anchor, unless it sits in a part its panel keeps mounted but hidden (the Script panel's two editors). */
function shownAnchor(selector: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(selector);
  return el?.closest('[hidden]') ? null : el;
}

/**
 * @param isCurrent Bail-out check: resolution is abandoned when the step it
 *   was started for is no longer the active one.
 */
export async function resolveAnchor(
  store: ViewerStoreApi,
  step: TourStep,
  isCurrent: () => boolean,
  loadPanel: typeof preloadDeferredPanel = preloadDeferredPanel,
): Promise<AnchorResolution> {
  if (!step.anchor) return { el: null, reason: 'anchor-missing', redocked: false };

  const selector = anchorSelector(step.anchor);
  let redocked = false;
  if (step.panel) {
    const s = store.getState();
    const detached = s.floatingPanels.some((p) => p.id === step.panel)
      || s.poppedOutIds.includes(step.panel);
    if (detached || !shownAnchor(selector)) {
      s.showWorkspacePanel(step.panel, 'programmatic');
      redocked = detached;
    }
  }

  // Network time is not anchor rot. Start the existing DOM timeout only once
  // the requested deferred panel's code is available, even on a slow link.
  if (step.panel) {
    if (!isCurrent()) return { el: null, redocked };
    try {
      await loadPanel(step.panel);
    } catch (error) {
      console.warn('[tour] panel module could not load', error);
      return { el: null, reason: 'anchor-missing', redocked };
    }
  }
  const deadline = performance.now() + RESOLVE_TIMEOUT_MS;
  while (performance.now() < deadline) {
    if (!isCurrent()) return { el: null, redocked };
    const el = shownAnchor(selector);
    if (el && el.isConnected) return { el, redocked };
    await nextFrame();
  }

  // Exhausted. A rail anchor whose panel the user hid from the activity bar
  // is not rot - report it distinctly so the PostHog rot insight stays clean.
  const hidden = step.panel
    ? store.getState().sidebarHiddenIds.includes(step.panel)
    : false;
  return { el: null, reason: hidden ? 'panel-hidden-by-user' : 'anchor-missing', redocked };
}
