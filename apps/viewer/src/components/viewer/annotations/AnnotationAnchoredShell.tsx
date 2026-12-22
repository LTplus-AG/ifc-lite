/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared virtual-anchor Radix popover shell and note textarea for viewport
 * annotations (`AnnotationPopover` and `AnnotationDropInput`, #5817).
 *
 * Neither component has a real DOM trigger: both project onto canvas-relative
 * coordinates resolved against a hidden 0×0 probe at the canvas origin, and
 * clamp to `AnnotationLayer`'s `boundaryEl` via `collisionBoundary`.
 */

import { useRef, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { HudSurface } from '@/components/viewport-ui/hud';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export const MAX_NOTE_LEN = 2000;
const SOFT_NOTE_LIMIT = 200;
const POPOVER_WIDTH = 280;
const POPOVER_OFFSET_X = 16;

type PopoverContentProps = ComponentPropsWithoutRef<typeof PopoverContent>;

export interface AnnotationAnchoredPopoverProps {
  anchorX: number;
  anchorY: number;
  boundaryEl: HTMLElement | null;
  ariaLabel: string;
  onDismiss: () => void;
  onEscapeKeyDown?: PopoverContentProps['onEscapeKeyDown'];
  onPointerDownOutside?: PopoverContentProps['onPointerDownOutside'];
  onOpenAutoFocus?: PopoverContentProps['onOpenAutoFocus'];
  children: ReactNode;
}

export function AnnotationAnchoredPopover({
  anchorX,
  anchorY,
  boundaryEl,
  ariaLabel,
  onDismiss,
  onEscapeKeyDown,
  onPointerDownOutside,
  onOpenAutoFocus,
  children,
}: AnnotationAnchoredPopoverProps) {
  // Read fresh on every `getBoundingClientRect()` call (including Radix's
  // `updatePositionStrategy="always"` per-frame re-measure).
  const anchorPointRef = useRef({ x: anchorX, y: anchorY });
  anchorPointRef.current = { x: anchorX, y: anchorY };
  const originRef = useRef<HTMLDivElement>(null);
  const virtualAnchorRef = useRef({
    getBoundingClientRect: () => {
      const origin = originRef.current?.getBoundingClientRect();
      const left = (origin?.left ?? 0) + anchorPointRef.current.x;
      const top = (origin?.top ?? 0) + anchorPointRef.current.y;
      return new DOMRect(left, top, 0, 0);
    },
  });

  return (
    <Popover open onOpenChange={(next) => { if (!next) onDismiss(); }}>
      {/* pure 0x0 measurement probe, never focusable */}
      <div ref={originRef} aria-hidden style={{ position: 'absolute', top: 0, left: 0, width: 0, height: 0 }} />
      <PopoverAnchor virtualRef={virtualAnchorRef} />
      <PopoverContent
        updatePositionStrategy="always"
        side="right"
        align="start"
        sideOffset={POPOVER_OFFSET_X}
        collisionPadding={8}
        collisionBoundary={boundaryEl}
        avoidCollisions
        onEscapeKeyDown={onEscapeKeyDown}
        onPointerDownOutside={onPointerDownOutside}
        onOpenAutoFocus={onOpenAutoFocus}
        asChild
      >
        {/* Radix supplies dialog focus and dismissal while HudSurface owns the viewport styling. */}
        {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role */}
        <HudSurface role="dialog"
          aria-label={ariaLabel}
          style={{ width: POPOVER_WIDTH }}
          className={cn(
            // The shared viewport card (#5491): no bespoke hue, border or shadow.
            'z-(--z-modal) overflow-hidden p-0',
            'animate-in fade-in-0 zoom-in-95 duration-150',
          )}
        >
          {children}
        </HudSurface>
      </PopoverContent>
    </Popover>
  );
}

export interface AnnotationNoteFieldProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  ariaLabel: string;
  placeholder: string;
  keyHints: string;
  rows: number;
}

export function AnnotationNoteField({
  textareaRef,
  value,
  onChange,
  onKeyDown,
  ariaLabel,
  placeholder,
  keyHints,
  rows,
}: AnnotationNoteFieldProps) {
  const charCountVisible = value.length >= SOFT_NOTE_LIMIT;
  const overSoftLimit = value.length > SOFT_NOTE_LIMIT;
  const overHardLimit = value.length > MAX_NOTE_LEN;

  return (
    <>
      <Textarea
        ref={textareaRef}
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        rows={rows}
        maxLength={MAX_NOTE_LEN + 100}
        className={cn(
          'inline-block min-h-0 resize-none font-mono text-xs leading-relaxed',
          'bg-background/60 text-popover-foreground',
          'border-border rounded-sm shadow-none',
          'px-2 py-1.5',
          overHardLimit
            ? 'focus-visible:ring-danger border-danger-border'
            : 'focus-visible:ring-overlay-accent/50 focus-visible:border-overlay-accent',
        )}
        spellCheck
        autoCorrect="on"
      />
      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs font-mono">
        <span className="text-muted-foreground">{keyHints}</span>
        {charCountVisible && (
          <span
            className={cn(
              'tabular-nums',
              overHardLimit
                ? 'text-danger'
                : overSoftLimit
                  ? 'text-status-warn'
                  : 'text-muted-foreground',
            )}
          >
            {value.length}/{MAX_NOTE_LEN}
          </span>
        )}
      </div>
    </>
  );
}
