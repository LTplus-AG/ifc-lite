/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber, localeCount } from '@/i18n/intlFormat';
import type { Cleared } from '@/lib/storage/in-use-lock';
import { SettingsGroup } from './SettingsGroup';
import { createStoredSpaceSource, loadStoredModels } from './stored-space-source';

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
  const [{ measure, subscribe, current, untilLeft }] = useState(createStoredSpaceSource);
  const space = useSyncExternalStore(subscribe, current);
  const [cleared, setCleared] = useState<Cleared | 'failed' | null>(null);
  const [busy, setBusy] = useState<'asking' | 'clearing' | null>(null);

  const clear = async () => {
    const signal = untilLeft();
    setBusy('asking');
    setCleared(null);
    try {
      // Models were opened or closed since the page was opened.
      const now = await measure();
      if (!now?.free) return;
      if (!await confirmDialog({
        title: t('settings.storedModels.clear'), description: t('settings.storedModels.confirm', { size: formatSpace(locale, now.free) }),
        confirmLabel: t('settings.storedModels.clear'), destructive: true, signal,
      })) return;
      setBusy('clearing');
      const { clearStoredModels } = await loadStoredModels();
      if (signal.aborted) return;
      const result = await clearStoredModels();
      setCleared(result);
      await measure();
    } catch (error) {
      console.warn('[StoredModels] not cleared:', error);
      setCleared('failed');
    } finally {
      setBusy(null);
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
      <output className="block space-y-1 text-xs text-muted-foreground">
        {busy === 'clearing' && <span className="block">{t('settings.storedModels.clearing')}</span>}
        {cleared === 'failed' && <span className="block">{t('settings.storedModels.clearFailed')}</span>}
        {outcome && <span className="block">{t('settings.storedModels.freed', { size: formatSpace(locale, outcome.freed) })}</span>}
        {outcome && outcome.failed > 0 && <span className="block">{t('settings.storedModels.failed', localeCount(locale, outcome.failed))}</span>}
        {stays && stays.inUse > 0 && <span className="block">{t('settings.storedModels.inUse', localeCount(locale, stays.inUse))}</span>}
        {stays && stays.unchecked > 0 && <span className="block">{t('settings.storedModels.unchecked', localeCount(locale, stays.unchecked))}</span>}
      </output>
    </SettingsGroup>
  );
}
