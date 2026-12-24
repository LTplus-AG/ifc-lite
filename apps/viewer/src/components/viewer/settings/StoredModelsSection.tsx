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
  // What is not empty must not read as 0.
  const [unit, size] = bytes >= 1024 ** 3 ? ['gigabyte', 1024 ** 3] as const
    : bytes >= 1024 ** 2 || bytes === 0 ? ['megabyte', 1024 ** 2] as const
      : bytes >= 1024 ? ['kilobyte', 1024] as const : ['byte', 1] as const;
  return formatLocaleNumber(locale, bytes / size, { style: 'unit', unit, maximumFractionDigits: 1 });
}

/** The space of the data the viewer keeps of opened models, and the button that frees it (#14851). */
export function StoredModelsSection() {
  const { t, locale } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [space, setSpace] = useState<StoredSpace | 'unreadable' | null>(null);
  const [cleared, setCleared] = useState<Cleared | 'failed' | null>(null);
  const [busy, setBusy] = useState<'asking' | 'clearing' | null>(null);
  const mounted = useRef(true);
  const latest = useRef(0);

  const measure = useCallback(async (): Promise<StoredSpace | null> => {
    const run = ++latest.current;
    const show = (now: StoredSpace | 'unreadable') => { if (mounted.current && run === latest.current) setSpace(now); };
    try {
      const now = await (await loadStoredModels()).measureStoredModels();
      show(now);
      return now;
    } catch (error) {
      console.warn('[StoredModels] space not measured:', error);
      show('unreadable');
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void measure();
    // Models may have been closed in another tab meanwhile.
    const again = () => { if (!document.hidden) void measure(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      mounted.current = false;
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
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
  const outcome = cleared !== 'failed' ? cleared : null;
  // As it is now: after clearing it is measured again, and a model may be closed later.
  const stays = measured ?? outcome;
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
        {outcome && <p>{t('settings.storedModels.freed', { size: formatSpace(locale, outcome.freed) })}</p>}
        {outcome && outcome.failed > 0 && <p>{t('settings.storedModels.failed', localeCount(locale, outcome.failed))}</p>}
        {stays && stays.inUse > 0 && <p>{t('settings.storedModels.inUse', localeCount(locale, stays.inUse))}</p>}
        {stays && stays.unchecked > 0 && <p>{t('settings.storedModels.unchecked', localeCount(locale, stays.unchecked))}</p>}
      </div>
    </SettingsGroup>
  );
}
