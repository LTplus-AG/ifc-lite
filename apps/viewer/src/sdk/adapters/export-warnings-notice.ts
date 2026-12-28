/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { localeCount } from '../../i18n/intlFormat.js';
import { getLocale, resolve as t } from '../../i18n/registry.js';
import { toast } from '@/components/ui/toast-store';

/**
 * Tells the user what `bim.export.ifc()` left out or changed, on screen until dismissed and
 * in the console (#14882). Also used for scripts, whose log may not be on screen. Repeating
 * the same export, as a Flow does, raises the count of the notice that is already there.
 */
export function showExportWarnings(warnings: readonly string[]): void {
  for (const warning of warnings) console.warn(`[bim.export.ifc] ${warning}`);
  const shown = warnings.slice(0, 5).map((warning) => warning.slice(0, 300)).join('\n');
  toast.persistentInfo(`${t('geometryExport.shell.warningsSummary', localeCount(getLocale(), warnings.length))}\n${shown}`);
}
