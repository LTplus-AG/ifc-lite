/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSettingsDialog } from './useSettingsDialog';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { useLatch } from '@/lib/use-latch';
import { lazyViewerRuntimeChunk } from '@/sdk/lazy-viewer-runtime';

const SettingsDialog = lazyViewerRuntimeChunk(async () => ({
  default: (await import('./SettingsDialog')).SettingsDialog,
}));

/** The mounted instance: opens on `openSettings()`, loading the dialog lazily. */
export function SettingsDialogHost() {
  const { t } = useTranslation();
  const props = useSettingsDialog();
  const mounted = useLatch(props.open);
  if (!mounted) return null;
  return (
    <ChunkErrorBoundary
      label="Settings"
      renderFallback={(fallback) => (
        <Dialog open={props.open} onOpenChange={props.onOpenChange}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>{t('common.settings')}</DialogTitle>
            {fallback}
          </DialogContent>
        </Dialog>
      )}
    >
      <SettingsDialog {...props} />
    </ChunkErrorBoundary>
  );
}
