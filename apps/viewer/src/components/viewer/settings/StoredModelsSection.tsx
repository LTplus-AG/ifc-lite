/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber, localeCount } from '@/i18n/intlFormat';
import type { Cleared, StoredSpace } from '@/lib/storage/in-use-lock';
import { SettingsGroup } from './SettingsGroup';

const loadStoredModels = () => import('@/lib/storage/stored-models');

function formatSpace(locale: string, bytes: number): string {
  const inGiB = bytes >= 1024 ** 3;
  return formatLocaleNumber(locale, bytes / (inGiB ? 1024 ** 3 : 1024 ** 2), {
    style: 'unit', unit: inGiB ? 'gigabyte' : 'megabyte', maximumFractionDigits: 1,
  });
}

/** The space of the data the viewer keeps of opened models, and the button that frees it (#14851). */
export function StoredModelsSection() {
  const { t, locale } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [space, setSpace] = useState<StoredSpace | 'unreadable' | null>(null);
  const [cleared, setCleared] = useState<Cleared | 'failed' | null>(null);
  const [busy, setBusy] = useState<'asking' | 'clearing' | null>(null);
  const mounted = useRef(true);

  const measure = useCallback(async (): Promise<StoredSpace | null> => {
    try {
      const now = await (await loadStoredModels()).measureStoredModels();
      if (mounted.current) setSpace(now);
      return now;
    } catch (error) {
      console.warn('[StoredModels] space not measured:', error);
      if (mounted.current) setSpace('unreadable');
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void measure();
    return () => { mounted.current = false; };
  }, [measure]);

  const clear = async () => {
    setBusy('asking');
    setCleared(null);
    try {
      // Models were opened or closed since the page was opened.
      const now = await measure();
      if (!now?.free) return;
      if (!await confirmDialog({
        title: t('settings.storedModels.clear'), description: t('settings.storedModels.confirm', { size: formatSpace(locale, now.free) }),
        confirmLabel: t('settings.storedModels.clear'), destructive: true,
      })) return;
      if (mounted.current) setBusy('clearing');
      const result = await (await loadStoredModels()).clearStoredModels();
      if (mounted.current) setCleared(result);
      await measure();
    } catch (error) {
      console.warn('[StoredModels] not cleared:', error);
      if (mounted.current) setCleared('failed');
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const measured = space !== null && space !== 'unreadable' ? space : null;
  // After clearing, what stayed is part of the result. Before, it explains why less can be cleared than is used.
  const counts = cleared && cleared !== 'failed' ? cleared : measured && { ...measured, failed: 0 };
  return (
    <SettingsGroup title={t('settings.storedModels.title')}>
      <p className="text-xs text-muted-foreground">{t('settings.storedModels.intro')}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          {space === null ? t('settings.storedModels.measuring')
            : measured ? t('settings.storedModels.space', { used: formatSpace(locale, measured.used), free: formatSpace(locale, measured.free) })
              : t('settings.storedModels.unreadable')}
        </p>
        <Button type="button" variant="outline" size="sm" disabled={busy !== null || !measured?.free} onClick={() => void clear()}>
          {t('settings.storedModels.clear')}
        </Button>
      </div>
      <div role="status" className="space-y-1 text-xs text-muted-foreground">
        {busy === 'clearing' && <p>{t('settings.storedModels.clearing')}</p>}
        {cleared === 'failed' && <p>{t('settings.storedModels.clearFailed')}</p>}
        {cleared && cleared !== 'failed' && <p>{t('settings.storedModels.freed', { size: formatSpace(locale, cleared.freed) })}</p>}
        {counts && counts.failed > 0 && <p>{t('settings.storedModels.failed', localeCount(locale, counts.failed))}</p>}
        {counts && counts.inUse > 0 && <p>{t('settings.storedModels.inUse', localeCount(locale, counts.inUse))}</p>}
        {counts && counts.unchecked > 0 && <p>{t('settings.storedModels.unchecked', localeCount(locale, counts.unchecked))}</p>}
      </div>
    </SettingsGroup>
  );
}
