/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

interface LandXmlPagerProps {
  page: number;
  pages: number;
  setPage(page: number): void;
  kind?: 'source' | 'alignment' | 'events';
}

export function LandXmlPager({ page, pages, setPage, kind = 'source' }: LandXmlPagerProps) {
  const { t } = useTranslation();
  if (pages <= 1) return null;
  const events = kind === 'events';
  const action = 'h-auto min-h-8 min-w-0 whitespace-normal break-words px-2 py-1';
  return (
    <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border px-2 py-1 text-xs">
      <Button type="button" variant="ghost" size="sm" className={action}
        disabled={page === 0} onClick={() => setPage(page - 1)}>
        {events ? t('properties.landXmlAlignment.previousEvents') : t('properties.landXmlSource.previous')}
      </Button>
      <span>{kind === 'source'
        ? t('properties.landXmlSource.page', { current: page + 1, total: pages })
        : `${page + 1} / ${pages}`}</span>
      <Button type="button" variant="ghost" size="sm" className={action}
        disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
        {events ? t('properties.landXmlAlignment.nextEvents') : t('properties.landXmlSource.next')}
      </Button>
    </div>
  );
}
