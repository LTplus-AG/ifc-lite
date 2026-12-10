/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { useLatch } from '@/lib/use-latch';
import { lazyViewerRuntimeChunk } from '@/sdk/lazy-viewer-runtime';
import {
  EVENT_OPEN_SETTINGS,
  SETTINGS_SECTIONS,
  type OpenSettingsDetail,
  type SettingsSection,
} from '@/lib/settings/open-settings';

const SettingsDialog = lazyViewerRuntimeChunk(async () => ({
  default: (await import('./SettingsDialog')).SettingsDialog,
}));

/** The mounted instance: opens on `openSettings()`, loading the dialog lazily. */
export function SettingsDialogHost() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSection>(SETTINGS_SECTIONS[0]);
  const mounted = useLatch(open);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const requested = (e as CustomEvent<OpenSettingsDetail | undefined>).detail?.section;
      setSection(requested ?? SETTINGS_SECTIONS[0]);
      setOpen(true);
    };
    window.addEventListener(EVENT_OPEN_SETTINGS, onOpen);
    return () => window.removeEventListener(EVENT_OPEN_SETTINGS, onOpen);
  }, []);
  if (!mounted) return null;
  return (
    <ChunkErrorBoundary
      label="Settings"
      renderFallback={(fallback) => (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>{t('common.settings')}</DialogTitle>
            {fallback}
          </DialogContent>
        </Dialog>
      )}
    >
      <SettingsDialog open={open} section={section} onSectionChange={setSection} onOpenChange={setOpen} />
    </ChunkErrorBoundary>
  );
}
