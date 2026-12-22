/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { cn } from '@/lib/utils';

/** A native colour swatch that opens the system picker. Give it a label or `aria-label`; size it with `className`. */
const ColorInput = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      type="color"
      className={cn('size-8 shrink-0 cursor-pointer rounded border bg-transparent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50', className)}
      {...props}
    />
  ),
);
ColorInput.displayName = 'ColorInput';

export { ColorInput };
