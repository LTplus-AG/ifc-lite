/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ChevronDown } from 'lucide-react';
import { CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useTranslation } from '@/i18n';
import { formatLocaleDate, formatLocaleNumber } from '@/i18n/intlFormat';
import { PersistentCollapsible } from './PersistentCollapsible';
import { INSPECTOR_CHEVRON, INSPECTOR_ROWS, INSPECTOR_SECTION, INSPECTOR_TITLE, INSPECTOR_TRIGGER, InspectorRow } from './inspector-ui';

/** What only someone looking into the file or the load asks for: folded until opened, then it stays open. */
export function ModelTechnicalDetails({ loadedAt, parseTime, maxExpressId }: {
  loadedAt: number;
  parseTime?: number;
  /** Already formatted; absent for a source without express ids. */
  maxExpressId?: string;
}) {
  const { t, locale } = useTranslation();
  return (
    <PersistentCollapsible id="model-technical-details" defaultOpen={false} className={INSPECTOR_SECTION}>
      <CollapsibleTrigger className={INSPECTOR_TRIGGER}>
        <span className={INSPECTOR_TITLE}>{t('properties.modelMetadata.technicalDetails')}</span>
        <ChevronDown className={INSPECTOR_CHEVRON} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={INSPECTOR_ROWS}>
          <InspectorRow label={t('properties.modelMetadata.loadedAt')} value={formatLocaleDate(locale, new Date(loadedAt), { dateStyle: 'short', timeStyle: 'medium' })} mono copy={false} />
          {parseTime != null && (
            <InspectorRow label={t('properties.modelMetadata.parseTime')} value={t('properties.modelMetadata.parseTimeValue', { ms: formatLocaleNumber(locale, parseTime, { maximumFractionDigits: 0 }) })} copy={false} />
          )}
          {maxExpressId !== undefined && <InspectorRow label={t('properties.modelMetadata.maxExpressId')} value={maxExpressId} copy={false} />}
        </div>
      </CollapsibleContent>
    </PersistentCollapsible>
  );
}
