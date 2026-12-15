/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cn } from '@/lib/utils';

/** The panes and the roof of `@ifc-lite/brand/mark/mark.svg` (pinned by `BrandMark.test.tsx`). */
const PANES = 'M54.36 12.64L39.26 21.36L39.26 43.33L54.36 34.61ZM73.99 51.18L58.90 59.90L58.90 88.67L73.99 79.95ZM34.73 37.58L19.63 46.30L19.63 68.26L34.73 59.55ZM54.36 76.12L39.26 84.83L39.26 100.00L54.36 91.28ZM19.63 12.64L34.73 21.36L34.73 29.73L19.63 21.01ZM0.00 37.58L15.10 46.30L15.10 88.67L0.00 79.95ZM39.26 51.18L54.36 59.90L54.36 68.26L39.26 59.55ZM19.63 76.12L34.73 84.83L34.73 100.00L19.63 91.28ZM56.63 38.54L71.73 47.25L56.63 55.97L41.53 47.25ZM17.36 24.94L32.46 33.65L17.36 42.37L2.27 33.65ZM37.00 63.47L52.09 72.19L37.00 80.91L21.90 72.19Z';
const ROOF = 'M37.00 0.00L52.09 8.72L37.00 17.43L21.90 8.72Z';
/** The product name: one spelling in every locale (brand rule), so not a catalogue string. */
export const PRODUCT_NAME = 'IFClite';

/**
 * The IFClite mark: ink panes and the red roof, the view's one red. Inline
 * so both follow the theme (an `<img>` cannot take CSS colours). Decorative:
 * the name beside it, or the control it sits in, carries the meaning.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 73.99 100" aria-hidden="true" focusable="false" className={cn('shrink-0', className)}>
      <path fill="currentColor" d={PANES} />
      <path fill="currentColor" className="text-brand-red" d={ROOF} data-mark-roof="" />
    </svg>
  );
}

/** The mark plus the name in the brand's wide lettering. Never uppercased.
 *  The mark is 24 px tall: smaller, its red roof shrinks below 5 px and the
 *  view loses its one red. */
export function BrandWordmark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex select-none items-center gap-1.5 text-sm leading-none text-foreground font-wide', className)}>
      <BrandMark className="h-6 w-auto" />
      {PRODUCT_NAME}
    </span>
  );
}
