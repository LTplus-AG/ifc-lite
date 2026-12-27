/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { shownRefusal, type Refusal, type Translate } from '../refusal';

/** A line an export reports: one the viewer can say in its language, or the exporter's own English (#14777). */
export type ExportWarning = string | Refusal;

/** What the user reads. Call it where the line is shown. */
export const shownWarning = (warning: ExportWarning, t?: Translate): string => typeof warning === 'string' ? warning : shownRefusal(warning, t);

/** The same line for scripts and logs, which read English. */
export const englishWarning = (warning: ExportWarning): string => typeof warning === 'string' ? warning : warning.reason;
