/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';
import { useScrollStrip } from './use-scroll-strip';

const Tabs = TabsPrimitive.Root;

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
    /** A strip wider than its box scrolls sideways instead of overflowing:
     *  no scrollbar, the edge that hides tabs fades, and the selected tab is
     *  kept in view (#8802; see `use-scroll-strip.ts`). */
    scrollable?: boolean;
  }
>(({ className, scrollable = false, ...props }, ref) => {
  const { setStrip, fade } = useScrollStrip(scrollable, ref);
  return (
    <TabsPrimitive.List
      ref={setStrip}
      className={cn(
        // No rule of its own: the strip usually sits under a titled header that
        // already draws one, and the 2 px underline marks the selected tab.
        'inline-flex h-9 items-center justify-center bg-transparent p-0 text-muted-foreground',
        className
      )}
      data-scroll-strip={scrollable ? '' : undefined}
      data-scroll-fade={fade}
      {...props}
    />
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      // Mono labels; the selected tab wears a 2 px ink underline (IFClite tabs).
      // A tab fills a horizontal strip's height; in a vertical list it keeps
      // its own, or the first tab would take the whole list.
      'inline-flex h-full data-[orientation=vertical]:h-auto items-center justify-center whitespace-nowrap px-3 py-1 font-mono text-xs transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground data-[state=active]:shadow-[inset_0_-2px_0_currentColor]',
      className
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      'mt-2',
      className
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
