/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { KeyboardEvent } from 'react';

/** The measured section bar and its compact copy must use identical trigger dimensions. */
export const sectionAction = 'h-6 gap-1 rounded-sm px-1.5 font-normal text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-3.5';
export const sectionField = 'h-6 rounded-sm border-border bg-background px-1 py-0.5 text-xs tabular-nums text-foreground shadow-none';

/** WebKit may clear isComposing before the confirmation keydown. */
export function sectionFieldKey(event: KeyboardEvent<HTMLInputElement>, commit: () => void, cancel?: () => void) {
  event.stopPropagation();
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    commit();
  } else if (event.key === 'Escape') {
    cancel?.();
  }
}
