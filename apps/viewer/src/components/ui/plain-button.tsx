/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A button with no chrome of its own: a list row, a section header or an
 * action set inside a line of text. `Button` fixes height, centring, nowrap,
 * weight and icon size, which such content has to undo one by one.
 *
 * It never submits a surrounding form unless told to, always shows keyboard
 * focus, and stays hoverable while disabled so a `title` can say why.
 */

import * as React from 'react';
import { cn } from '@/lib/utils';

export interface PlainButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Spans its container and aligns left; the focus ring sits inside so a scroller cannot clip it. */
  row?: boolean;
}

const PlainButton = React.forwardRef<HTMLButtonElement, PlainButtonProps>(
  ({ className, row = false, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        'transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed',
        row && 'w-full text-left focus-visible:ring-inset',
        className,
      )}
      {...props}
    />
  ),
);
PlainButton.displayName = 'PlainButton';

export { PlainButton };
