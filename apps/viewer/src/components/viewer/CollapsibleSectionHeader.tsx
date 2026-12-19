/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { CollapsibleTrigger } from '@/components/ui/collapsible';
import { PlainButton } from '@/components/ui/plain-button';
import { cn } from '@/lib/utils';

/** The full-width heading that opens and closes a `Collapsible` section of a settings panel. */
export function CollapsibleSectionHeader({ title, icon: Icon, meta, className }: {
  title: string;
  icon?: LucideIcon;
  /** Quiet text before the chevron, such as a count. */
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <CollapsibleTrigger asChild>
      <PlainButton row className={cn('group flex items-center gap-2 px-4 py-2 hover:bg-muted/50', className)}>
        {Icon && <Icon className="h-4 w-4 text-muted-foreground" />}
        <span className="flex-1 text-sm font-medium">{title}</span>
        {meta !== undefined && <span className="text-xs text-muted-foreground">{meta}</span>}
        <ChevronRight className="h-4 w-4 text-muted-foreground group-data-[state=open]:rotate-90" />
      </PlainButton>
    </CollapsibleTrigger>
  );
}
