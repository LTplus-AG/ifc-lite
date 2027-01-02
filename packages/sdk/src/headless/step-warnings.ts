/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExportWarningDetail } from '@ifc-lite/export';

/**
 * `bim.export.ifc` returns the file's text alone, so what the export left out
 * or changed goes to the caller's `onWarnings`, or to the console without one
 * (stderr under Node), never nowhere (#14882).
 */
export function reportStepWarnings(
  warnings: readonly string[],
  onWarnings?: (warnings: readonly string[], details: readonly ExportWarningDetail[]) => void,
  details: readonly ExportWarningDetail[] = [],
): void {
  if (warnings.length === 0) return;
  if (typeof onWarnings === 'function') onWarnings(warnings, details);
  else for (const warning of warnings) console.warn(`[bim.export.ifc] ${warning}`);
}
