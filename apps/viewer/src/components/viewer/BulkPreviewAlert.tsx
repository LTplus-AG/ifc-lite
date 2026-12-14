/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Eye } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { BulkQueryPreview } from '@ifc-lite/mutations';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

/** `BulkPropertyEditor`'s Preview outcome: matched entities and estimated mutations, or no matches. */
export function BulkPreviewAlert({ preview }: { preview: BulkQueryPreview }) {
  const { t, locale } = useTranslation();
  return (
    <Alert variant={preview.matchedCount > 0 ? 'default' : 'destructive'}>
      <Eye className="h-4 w-4" />
      <AlertTitle>{t('bulkPropertyEditor.previewResult')}</AlertTitle>
      <AlertDescription>
        {preview.matchedCount > 0
          ? t('bulkPropertyEditor.previewMatches', {
              count: preview.matchedCount,
              matches: formatLocaleNumber(locale, preview.matchedCount),
              mutations: formatLocaleNumber(locale, preview.estimatedMutations),
            })
          : t('bulkPropertyEditor.previewNoMatches')}
      </AlertDescription>
    </Alert>
  );
}
