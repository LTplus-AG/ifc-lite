/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one header row of a docked tool panel (#8802 R3a): icon, title, an
 * optional count or status, at most two visible actions, an overflow menu
 * holding the rest, and the close control.
 *
 * Actions are data, not buttons, so the header can choose where each one
 * renders. They are listed in priority order. The first two render inline
 * as icon buttons while they fit, and everything else is a labelled row in
 * the "More actions" menu. When the dock is narrow, the inline actions move
 * into the menu first. The title truncates only when even that is not
 * enough, so the panel's name never gives way to an icon row ("BCF …"). In
 * the narrowest dock a truncated title would keep a letter or two; there it
 * takes its own line above the controls, without the icon (#14747).
 *
 * A `leading` control (a run slot's Re-run or Cancel) always stays visible
 * and takes one of the two inline places.
 *
 * A docked side panel has a single title row, which its frame owns
 * (`panel-frame.ts`): there the header also carries the panel's shared symbol
 * and, at the end of its menu, the window commands.
 *
 * During a guided tour, the action carrying the current step's anchor moves
 * to the front and keeps an inline place even in the narrowest dock. A closed
 * menu has no live anchor, so a tour pointing into it would skip its step.
 *
 * Dialogs opened by an action must be mounted by the panel, outside this
 * header: a dialog rendered inside a menu item would unmount with the menu.
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, MoreHorizontal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { IconButton } from './icon-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './dropdown-menu';
import { resolveTourAnchor, useTourStore } from '@/lib/tours/tour-store';
import { useHostShowsPanelTitle } from './panel-host-header';
import { usePanelFrame, type PanelFrame } from './panel-frame';

export interface PanelHeaderAction {
  /** Stable key; also `data-panel-action` on the rendered control. */
  id: string;
  /** Accessible name, tooltip and menu row text. */
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** A toggle's state: pressed inline, a checked row in the menu. */
  pressed?: boolean;
  /** Something waits for a decision (BCF outbox). The overflow trigger carries a dot while it is hidden there. */
  attention?: boolean;
  /** `data-*` attributes (tour anchors) for the control. */
  data?: { [attribute: `data-${string}`]: string };
}

/** An action, or nothing (a hook whose action does not apply right now). */
export type PanelHeaderActionSlot = PanelHeaderAction | null | false | undefined;

export interface PanelHeaderProps {
  icon?: React.ReactNode;
  title: string;
  /** A count or status beside the title. */
  meta?: React.ReactNode;
  /** In priority order; see the module comment. */
  actions?: readonly PanelHeaderActionSlot[];
  /** Always-visible control before the actions (Re-run, Cancel, a text button). */
  leading?: React.ReactNode;
  onClose?: () => void;
  /** The close control's accessible name; "Close" by default. */
  closeLabel?: string;
  /** Hide the icon and title (a host panel's header already names it). */
  untitled?: boolean;
  /** Keep a view-specific title when the host only names the panel. */
  showHostedTitle?: boolean;
  className?: string;
  /** Only for the frame's own header, when the panel brings none (`panel-frame.ts`). */
  frame?: PanelFrame;
}

/** Inline places in the header, a `leading` control included. */
const MAX_INLINE = 2;
/** One 28px icon button plus the 4px gap before it. */
const SLOT_PX = 32;
/** The row's horizontal padding plus the gap between title and actions. */
const CHROME_PX = 32;
/** The icon plus the gap after it. */
const ICON_PX = 24;
/** Less than this beside the controls does not name a panel (icon, count and about five letters). */
const TITLE_MIN_PX = 88;

export function PanelHeader({
  icon, title, meta, actions = [], leading, onClose, closeLabel, untitled = false, showHostedTitle = false, className, frame: ownFrame,
}: PanelHeaderProps) {
  const { t } = useTranslation();
  // The dock and phone sheet own the panel title and Close. A view can
  // keep its own heading when it conveys state beyond the panel name.
  const hosted = useHostShowsPanelTitle();
  const titled = !untitled && (!hosted || showHostedTitle);
  // A docked side panel has one title row, in its frame: this header draws itself there.
  const claimed = usePanelFrame(!hosted && !untitled && !ownFrame);
  const frame = ownFrame ?? claimed;
  const close = onClose ?? frame?.onClose;
  const closable = Boolean(close) && !hosted;
  const symbol = frame ? frame.icon : icon;
  const tourAnchor = useTourStore((s) => (
    !s.tourId || s.status === 'idle' ? null : s.activeAnchor ?? resolveTourAnchor(s.tourId, s.stepIndex)
  ));
  const listed = actions.filter((action): action is PanelHeaderAction => Boolean(action));
  const toured = tourAnchor ? listed.find((action) => action.data?.['data-tour'] === tourAnchor) : undefined;
  const present = toured ? [toured, ...listed.filter((action) => action !== toured)] : listed;
  const budget = Math.max(0, MAX_INLINE - (leading ? 1 : 0));
  const inlineCount = useInlineCount(budget, present.length, {
    close: closable || Boolean(frame?.corner), menu: Boolean(frame?.menu), title, icon: titled && Boolean(symbol), host: claimed?.slot,
  });
  const inlineShown = toured ? Math.max(inlineCount.count, Math.min(1, budget)) : inlineCount.count;
  const inline = present.slice(0, inlineShown);
  const overflow = present.slice(inlineShown);

  if (hosted && !titled && !leading && !meta && present.length === 0) return null;

  const row = (
    <div
      ref={inlineCount.rootRef}
      onPointerDown={frame?.onPointerDown}
      data-panel-header=""
      className={cn('flex shrink-0 items-center gap-2 border-b border-border px-3', inlineCount.stacked ? 'flex-wrap gap-y-1 py-1.5' : 'h-9',
        frame?.onPointerDown && 'cursor-grab touch-none select-none active:cursor-grabbing', className)}
    >
      {titled && (
        <div ref={inlineCount.titleGroupRef} className={cn('flex min-w-0 items-center gap-2', inlineCount.stacked ? 'basis-full' : 'flex-1')}>
          {symbol && !inlineCount.stacked && <span aria-hidden="true" data-panel-icon="" className="flex shrink-0 text-muted-foreground [&>svg]:h-4 [&>svg]:w-4">{symbol}</span>}
          <h2 className="min-w-0 truncate text-sm font-medium" title={title}>{title}</h2>
          {meta && <span className="flex shrink-0 items-center">{meta}</span>}
        </div>
      )}
      {/* Hosted, the title goes but its data (a result count) stays. */}
      {hosted && !titled && meta && <span className="flex min-w-0 items-center">{meta}</span>}
      <div ref={inlineCount.actionsRef} className="ml-auto flex shrink-0 items-center gap-1">
        {leading}
        {inline.map((action) => (
          <IconButton
            key={action.id}
            label={action.label}
            variant={action.pressed || action.attention ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-pressed={action.pressed}
            disabled={action.disabled}
            onClick={action.onSelect}
            data-panel-action={action.id}
            {...action.data}
          >
            {action.icon}
          </IconButton>
        ))}
        {(overflow.length > 0 || frame?.menu) && <PanelHeaderOverflow actions={overflow} menu={frame?.menu} label={t(frame?.menu ? 'panelHeader.options' : 'panelHeader.moreActions')} />}
        {closable && (
          <IconButton label={closeLabel ?? t('common.close')} size="icon-xs" onClick={close} data-panel-close="">
            <X />
          </IconButton>
        )}
        {!closable && frame?.corner}
      </div>
    </div>
  );
  return claimed?.slot ? createPortal(row, claimed.slot) : row;
}

function PanelHeaderOverflow({ actions, menu, label }: { actions: readonly PanelHeaderAction[]; menu?: React.ReactNode; label: string }) {
  const attention = actions.some((action) => action.attention);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={label} size="icon-xs" className="relative" data-panel-overflow="">
          <MoreHorizontal />
          {attention && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.id}
            disabled={action.disabled}
            onSelect={action.onSelect}
            {...(action.pressed === undefined ? {} : { role: 'menuitemcheckbox', 'aria-checked': action.pressed })}
            className="gap-2 text-xs"
            data-panel-action={action.id}
            {...action.data}
          >
            <span aria-hidden="true" className="flex shrink-0 text-muted-foreground [&>svg]:h-4 [&>svg]:w-4">{action.icon}</span>
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
            {action.attention && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />}
            {action.pressed && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
          </DropdownMenuItem>
        ))}
        {actions.length > 0 && menu && <DropdownMenuSeparator />}
        {menu}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How many actions fit inline. The title's natural width (its `scrollWidth`,
 * whether or not it is truncated right now) is reserved first, so actions
 * leave for the overflow menu before the title gives up a single character.
 * `stacked`: even then the title would be cut below `TITLE_MIN_PX`, so it goes
 * on its own line and the actions have the next one to themselves.
 * Without layout (a unit test, a hidden dock) the full budget applies.
 */
function useInlineCount(budget: number, actionCount: number, { close: hasClose, menu: hasMenu, title, icon: hasIcon, host }: {
  close: boolean; menu: boolean; title: string; icon: boolean;
  /** Where the row is drawn. Another place is another element, to be observed anew. */
  host: HTMLElement | null | undefined;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const titleGroupRef = React.useRef<HTMLDivElement>(null);
  const actionsRef = React.useRef<HTMLDivElement>(null);
  const wanted = Math.min(budget, actionCount);
  const [count, setCount] = React.useState(wanted);
  const [stacked, setStacked] = React.useState(false);

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const width = root.clientWidth;
      if (width === 0) { setCount(wanted); setStacked(false); return; }
      const titleGroup = titleGroupRef.current;
      let titleWidth = 0;
      if (titleGroup) {
        // The icon is counted from its prop: stacking removes it, which must not undo the stacking.
        const texts = (Array.from(titleGroup.children) as HTMLElement[]).filter((child) => !child.matches('[data-panel-icon]'));
        for (const child of texts) titleWidth += Math.max(child.scrollWidth, child.offsetWidth);
        titleWidth += Math.max(0, texts.length - 1) * 8 + (hasIcon ? ICON_PX : 0);
      }
      // Controls that never move: `leading` and close.
      let fixed = hasClose ? SLOT_PX : 0;
      const leadingEl = actionsRef.current?.firstElementChild as HTMLElement | null;
      if (leadingEl && !leadingEl.matches('[data-panel-action],[data-panel-overflow],[data-panel-close]')) {
        fixed += leadingEl.offsetWidth + 4;
      }
      const controls = (k: number) => CHROME_PX + fixed + k * SLOT_PX + (actionCount - k > 0 || hasMenu ? SLOT_PX : 0);
      const stack = controls(0) + Math.min(titleWidth, TITLE_MIN_PX) > width;
      const beside = stack ? 0 : titleWidth;
      let fit = 0;
      for (let k = wanted; k >= 0; k--) {
        if (controls(k) + beside <= width) { fit = k; break; }
      }
      setCount(fit);
      setStacked(stack);
    };
    measure();
    // The title group's content can widen while the root keeps its width (a
    // topic count going from 9 to 10), so a content change measures again too.
    const titleGroup = titleGroupRef.current;
    const content = titleGroup && typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    if (content && titleGroup) content.observe(titleGroup, { childList: true, subtree: true, characterData: true });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(root);
    return () => {
      content?.disconnect();
      resize?.disconnect();
    };
  }, [wanted, actionCount, hasClose, hasMenu, title, hasIcon, host]);

  return { count: Math.min(count, wanted), stacked, rootRef, titleGroupRef, actionsRef };
}
