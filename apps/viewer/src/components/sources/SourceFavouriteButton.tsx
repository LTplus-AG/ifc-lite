/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Star } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { cn } from '@/lib/utils';

/**
 * The star that keeps a file or folder within reach. File listings render every
 * row, up to thousands, so it carries a native `title` rather than mounting a
 * tooltip per row.
 */
export function SourceFavouriteButton({ pressed, label, onClick, className }: {
  pressed: boolean;
  /** What a press does next, with the item's name. */
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <PlainButton aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent hover:text-foreground', pressed ? 'text-foreground' : 'text-muted-foreground', className)}>
      <Star className={cn('size-3.5', pressed && 'fill-current')} aria-hidden />
    </PlainButton>
  );
}
