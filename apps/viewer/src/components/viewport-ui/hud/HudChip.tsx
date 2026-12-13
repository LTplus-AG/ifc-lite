/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { HudSurface } from './HudSurface';

export interface HudChipAction {
  onClick: () => void;
  /** Translated accessible name — required since the button is icon-only. */
  'aria-label': string;
  /** Optional hover tooltip, when the action wants more than its accessible name. */
  title?: string;
  icon: ReactNode;
}

export interface HudChipProps {
  children: ReactNode;
  icon?: ReactNode;
  /** e.g. a section/measurements chip's eye toggle (#5893). Rendered first
   *  among the actions, since it flips the chip's own on-screen state
   *  rather than acting on what it names. */
  toggle?: HudChipAction;
  /** e.g. the parked-section chip's "resume" arrow (#5478 §6, item 18). */
  resume?: HudChipAction;
  /** e.g. dismiss for a chip the user can permanently clear. */
  dismiss?: HudChipAction;
  /** A state that is on (an isolation or filter narrowing the view): the
   *  chip wears the shared active state over its HUD surface (#8802 R4). */
  active?: boolean;
  /** Render as `<output>` for polite live status chips instead of `role="status"`. */
  as?: 'div' | 'output';
  /** e.g. `alert` for an assertive warning chip. */
  role?: string;
  /** Paired with `role`; defaults follow from `role` when omitted. */
  'aria-live'?: 'polite' | 'assertive' | 'off';
  className?: string;
}

/**
 * A short status chip — "Section parked · Resume", a solo/storey pill, a
 * Cesium status flag — on the shared `HudSurface`, with an optional toggle,
 * resume and/or dismiss action. None of the actions render text of their
 * own; the caller supplies the translated `aria-label`.
 */
export function HudChip({ children, icon, toggle, resume, dismiss, active, as, role, 'aria-live': ariaLive, className }: HudChipProps) {
  const effectiveAs = as ?? (role === 'status' ? 'output' : 'div');
  return (
    <HudSurface
      as={effectiveAs}
      data-active={active ? '' : undefined}
      className={cn(
        'flex max-w-[13rem] items-center gap-1.5 px-2 py-1 text-xs',
        active && 'border-active-border active-overlay text-active',
        className,
      )}
      role={effectiveAs === 'output' ? undefined : role}
      aria-live={ariaLive ?? (effectiveAs === 'output' ? 'polite' : role === 'alert' ? 'assertive' : undefined)}
    >
      {icon}
      {/* Bounded so a chip can never outgrow the HUD's side lane (`ViewportHud`). */}
      <span className="min-w-0 truncate tabular-nums">{children}</span>
      {toggle && (
        <button
          type="button"
          onClick={toggle.onClick}
          aria-label={toggle['aria-label']}
          title={toggle.title}
          className={cn('rounded-sm p-0.5 hover:bg-accent', active ? 'text-active' : 'text-muted-foreground')}
        >
          {toggle.icon}
        </button>
      )}
      {resume && (
        <button
          type="button"
          onClick={resume.onClick}
          aria-label={resume['aria-label']}
          title={resume.title}
          className="rounded-sm p-0.5 text-overlay-accent hover:bg-overlay-accent-soft"
        >
          {resume.icon}
        </button>
      )}
      {dismiss && (
        <button
          type="button"
          onClick={dismiss.onClick}
          aria-label={dismiss['aria-label']}
          title={dismiss.title}
          className={cn('rounded-sm p-0.5 hover:bg-accent', active ? 'text-active' : 'text-muted-foreground')}
        >
          {dismiss.icon}
        </button>
      )}
    </HudSurface>
  );
}
