/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cn } from '@/lib/utils';

/** The Flow panels' outlined button (merged onto `<Button variant="ghost">`). */
export const FLOW_BUTTON = 'h-auto rounded border border-border px-2 py-0.5 text-xs font-normal hover:bg-muted [&_svg]:size-3';

/** The same button for a panel's next action: Run, Approve or Resume. */
export const FLOW_PRIMARY_BUTTON = cn(FLOW_BUTTON, 'border-primary text-primary hover:text-primary');

/** Compact bordered file-picker button inside Flow `<Input type="file">` controls. */
export const FLOW_FILE_INPUT = 'file:mr-2 file:border file:border-border file:bg-muted file:px-1.5 file:py-0.5 file:text-xs file:font-normal';
