/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The ribbon's command band. Wider than the window (a long locale, a narrow
 *  desktop), it scrolls sideways and shows it (`ui/scroll-strip.tsx`). */

import type { ReactNode } from 'react';
import { ScrollStrip } from '@/components/ui/scroll-strip';
import { TabsContent } from '@/components/ui/tabs';

export function RibbonBand({ value, ariaLabel, children }: { value: string; ariaLabel: string; children: ReactNode }) {
  return (
    <ScrollStrip>
      {(strip) => (
        <TabsContent {...strip} value={value} aria-label={ariaLabel}
          className="shell-ribbon-band mt-0 scroll-px-6 overflow-x-auto overflow-y-hidden">
          <div className="flex h-12 w-max min-w-full items-stretch px-1">{children}</div>
        </TabsContent>
      )}
    </ScrollStrip>
  );
}
