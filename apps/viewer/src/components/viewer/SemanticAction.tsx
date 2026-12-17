/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Profile and assistant actions may have long translated labels in the narrow sidebar. */
export function SemanticAction({ className, ...props }: Omit<ButtonProps, 'type' | 'variant'>) {
  return (
    <Button
      {...props}
      type="button"
      variant="outline"
      className={cn('h-auto min-h-9 max-w-full whitespace-normal break-words px-3 py-2', className)}
    />
  );
}
