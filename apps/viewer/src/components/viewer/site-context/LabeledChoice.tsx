/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComponentProps } from 'react';
import { SegmentedControl } from '@/components/ui/segmented-control';

/** A compact choice with its name written above it; the control itself names it for screen readers only. */
export function LabeledChoice(props: Omit<ComponentProps<typeof SegmentedControl>, 'size'>) {
  return (
    <div className="space-y-1">
      <p aria-hidden="true" className="text-xs text-muted-foreground">{props.label}</p>
      <SegmentedControl {...props} size="sm" />
    </div>
  );
}
