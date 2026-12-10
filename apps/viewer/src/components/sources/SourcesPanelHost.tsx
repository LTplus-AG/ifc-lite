/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/components/ui/panel-header';
import { useTranslation } from '@/i18n';
import { useSourceHost } from '@/services/sources/source-host-context';
import { useSourceProviderHydration } from './useSourceProviderHydration';
import { SourcesPanel } from './SourcesPanel';

export function SourcesPanelHost({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const host = useSourceHost();
  const { state, retry } = useSourceProviderHydration(host);

  if (state === 'ready') return <SourcesPanel onClose={onClose} />;
  const title = t('sources.sourcesPanel.title');
  return <div className="flex h-full flex-col">
    <PanelHeader title={title} onClose={onClose} />
    <div className="space-y-2 p-4 text-sm text-muted-foreground">
      {state === 'loading' ? <output>{t('common.loading')}</output> : <>
        <p role="alert">{t('viewerShell.chunkError.loadFailed', { label: title })}</p>
        <Button type="button" variant="outline" size="sm" onClick={retry}>{t('common.retry')}</Button>
      </>}
    </div>
  </div>;
}
