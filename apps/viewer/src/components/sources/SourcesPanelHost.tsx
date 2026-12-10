/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/components/ui/panel-header';
import { useTranslation } from '@/i18n';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk } from '@/lib/lazy-chunk';
import { ensureBuiltInSourceProviders, useSourceHost } from '@/services/sources/source-host-context';
import type { SourceHost } from '@/services/sources/source-host';
import { SourcesPanel } from './SourcesPanel';

export function SourcesPanelHost({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const host = useSourceHost();
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ host: SourceHost; attempt: number; state: 'ready' | 'failed' }>();
  const state = settled?.host === host && settled.attempt === attempt ? settled.state : 'loading';

  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => ensureBuiltInSourceProviders(host)).then(
      () => { if (mounted) setSettled({ host, attempt, state: 'ready' }); },
      (error: unknown) => {
        if (!mounted) return;
        setSettled({ host, attempt, state: 'failed' });
        console.warn('[sources] Could not load built-in providers', error);
        if (isChunkLoadError(error)) {
          recoverChunkLoad();
          captureUnavailableChunk(error);
        }
      },
    );
    return () => { mounted = false; };
  }, [host, attempt]);

  if (state === 'ready') return <SourcesPanel onClose={onClose} />;
  const title = t('sources.sourcesPanel.title');
  return <div className="flex h-full flex-col">
    <PanelHeader title={title} onClose={onClose} />
    <div className="space-y-2 p-4 text-sm text-muted-foreground">
      {state === 'loading' ? <output>{t('common.loading')}</output> : <>
        <p role="alert">{t('viewerShell.chunkError.loadFailed', { label: title })}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>{t('common.retry')}</Button>
      </>}
    </div>
  </div>;
}
