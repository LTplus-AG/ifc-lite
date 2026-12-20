/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComponentPropsWithRef } from 'react';
import { cn } from '@/lib/utils';

/** Native grouping, arrow navigation and form submission. Supply a wrapping label or accessible name. */
export function Radio({ className, ...props }: Omit<ComponentPropsWithRef<'input'>, 'type'> & { name: string }) {
  return (
    <input
      {...props}
      type="radio"
      className={cn(
        'size-4 shrink-0 align-middle accent-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
    />
  );
}
