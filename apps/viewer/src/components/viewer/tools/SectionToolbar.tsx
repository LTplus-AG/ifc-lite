/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Section tool's bar on the HUD's top-center region (#5499, charter
 * #5478 §6; two rows since #7545):
 *
 *   ✂ SECTION │ ◉A  ◉B  ◉C ⋯ │ ＋ Add plane │                       │ ✕
 *   Flip │ 1.20 m ▾ │ Cap ▾ │ ◉ Cut │ 2D section
 *
 * Row 1 says WHICH planes exist (chips, in creation order, the active one
 * filled, plus the one menu that adds a plane); row 2 edits the ACTIVE plane,
 * so no control has to say which plane it means. With no plane yet, row 2
 * offers the ways to start a cut instead (#8672):
 *
 *   ✂ SECTION │ Views ▾ ✕
 *   New cut: Down (Z)  Front (Y)  Side (X) │ Face…  Box
 *
 * Row 1 is then short enough to always keep the heading and the Views label,
 * so a first-time user sees which tool is open and what it can do.
 *
 * Registered as the `section` row's `Bar` in `TOOL_HUD`, so `ToolOverlays`
 * places it (top-center, order 0); this component never positions itself.
 */

import { X } from 'lucide-react';
import { Section } from '@/icons';
import { Button } from '@/components/ui/button';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import {
  HudPopover,
  HudPopoverAnchor,
  HudToolbar,
  useHudBarTier,
} from '../../viewport-ui/hud';
import { HudDivider } from '../../viewport-ui/hud/HudToggle';
import { SectionActivePlaneRow } from './SectionActivePlaneRow';
import { SectionAddMenu, SectionEmptyAdd } from './SectionAddMenu';
import { SectionPlaneChips } from './SectionPlaneChips';
import { SectionViewsMenu } from './SectionViewsMenu';
import { useSectionPlaneSet } from './useSectionPlaneSet';
import { SectionBarMeasureContext } from './SectionBarMeasure';

/** One unbreakable run of controls on the bar. */
const GROUP = 'flex items-center gap-1';
/** One row of the bar; wraps only as a last resort in a very narrow lane. */
const ROW = 'flex flex-wrap items-center justify-center gap-1';
/** The bar's forms (#6315): with the caption; without it; and without it with icon-only controls. */
const TIER_CAPTION = 0;
const TIER_NO_CAPTION = 1;
const TIER_COMPACT = 2;
const OFFSCREEN = { position: 'fixed', top: -9999, left: -9999, visibility: 'hidden' } as const;

export function SectionToolbar() {
  const { t } = useTranslation();
  // The bar must fit the top-center lane as ONE block of rows: when it does not, the caption
  // steps down (#5975), then the controls drop their words, instead of the bar pushing out
  // of its lane (#6315) or breaking mid-group. The two fuller forms are measured offscreen;
  // the compact one is the smallest and the fallback.
  const { measureRef, tier } = useHudBarTier(TIER_COMPACT);
  const setActiveTool = useViewerStore((s) => s.setActiveTool);
  const { count, atLimit } = useSectionPlaneSet();

  const caption = (
    <span className="flex items-center gap-1 whitespace-nowrap px-1 text-xs font-semibold text-foreground">
      <Section aria-hidden className="h-4 w-4" />
      {t('sectionTool.heading')}
    </span>
  );
  const empty = count === 0;
  const planes = empty ? null : (
    <>
      <SectionPlaneChips />
      <SectionAddMenu atLimit={atLimit} />
    </>
  );
  // Row 2: the active plane's controls, or with no plane yet the ways to start a cut.
  const row2 = (compact: boolean) => (empty ? <SectionEmptyAdd /> : <SectionActivePlaneRow compact={compact} />);
  const close = (compact: boolean) => (
    <>
      <HudDivider />
      <SectionViewsMenu compact={compact} />
      <Button variant="ghost" size="icon-sm" className="h-6 w-6" onClick={() => setActiveTool('select')} title={t('common.close')} aria-label={t('common.close')}>
        <X className="h-3.5 w-3.5" />
      </Button>
    </>
  );

  // With no plane, row 1 holds only the heading, Views and close, so it never needs to step down.
  const row1 = (withCaption: boolean, compact: boolean) => (
    <>
      <span className={GROUP}>
        {(withCaption || empty) && caption}
        {withCaption && !empty && <HudDivider />}
        {planes}
      </span>
      <span className={GROUP}>{close(compact && !empty)}</span>
    </>
  );
  /** One offscreen copy of the whole bar in a given form, to measure how wide that form is. */
  const measured = (form: number, withCaption: boolean) => (
    <HudPopover>
      <div ref={measureRef(form)} aria-hidden="true" inert style={OFFSCREEN} className="flex w-max flex-col gap-1 px-1.5">
        <SectionBarMeasureContext.Provider value>
          <div className="flex flex-nowrap items-center justify-center gap-1">{row1(withCaption, false)}</div>
          <div className="flex flex-nowrap items-center justify-center gap-1">{row2(false)}</div>
        </SectionBarMeasureContext.Provider>
      </div>
    </HudPopover>
  );

  return (
    <>
      {measured(TIER_CAPTION, true)}
      {measured(TIER_NO_CAPTION, false)}
      {/* The Cap popover is anchored to the whole bar, not to its trigger: when
          the bar wraps in a narrow top-center lane the trigger can sit on a
          middle row, and a trigger-anchored popover then opens over the rows
          below it (#5481). Anchored to the bar it always opens under the bar. */}
      <HudPopover>
        <HudPopoverAnchor asChild>
          <HudToolbar
            data-tool-bar="section"
            data-testid="section-toolbar"
            data-bar-tier={tier}
            className="flex-col flex-nowrap"
            {...tourAnchor(TOUR_ANCHORS.sectionPanel)}
          >
            <div className={ROW}>{row1(tier === TIER_CAPTION, tier === TIER_COMPACT)}</div>
            <div className={ROW} data-testid={empty ? 'section-start-row' : 'section-active-row'}>
              {row2(tier === TIER_COMPACT)}
            </div>
          </HudToolbar>
        </HudPopoverAnchor>
      </HudPopover>
    </>
  );
}
