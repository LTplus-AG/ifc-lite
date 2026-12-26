/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { localeCount, useTranslation } from '@/i18n';
import { shownWarning, type ExportWarning } from '@/lib/export/shown-warning';

/** The exporter's diagnostics, with an optional display cap for large STEP reports. `open` shows the list without a click. */
export function ExportWarningDetails({ warnings, limit = warnings.length, open = false }: { warnings: readonly ExportWarning[]; limit?: number; open?: boolean }) {
  const { t, locale } = useTranslation();
  const visible = warnings.slice(0, limit);
  const remaining = warnings.length - visible.length;
  return (
    <details open={open} className="text-xs text-muted-foreground border rounded p-2">
      <summary className="cursor-pointer select-none">
        {t('geometryExport.shell.warningsSummary', localeCount(locale, warnings.length))}
      </summary>
      <ul className="list-disc pl-4 mt-1 space-y-0.5 break-words">
        {visible.map((warning, index) => <li key={index}>{shownWarning(warning, t)}</li>)}
      </ul>
      {remaining > 0 && <p>{t('exportDialog.warningsMore', localeCount(locale, remaining))}</p>}
    </details>
  );
}
