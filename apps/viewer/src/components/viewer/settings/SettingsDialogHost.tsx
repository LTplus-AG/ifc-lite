/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense, useEffect, useState } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { ensureViewerRuntime } from '@/sdk/extension-host-context';
import {
  EVENT_OPEN_SETTINGS,
  SETTINGS_SECTIONS,
  type OpenSettingsDetail,
  type SettingsSection,
} from '@/lib/settings/open-settings';

const SettingsDialog = lazyChunk(() =>
  Promise.all([import('./SettingsDialog'), ensureViewerRuntime()]).then(([m]) => ({
    default: m.SettingsDialog,
  })),
);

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
            <DialogTitle>{t('settings.title')}</DialogTitle>
            {fallback}
          </DialogContent>
        </Dialog>
      )}
    >
      <Suspense fallback={null}>
        <SettingsDialog open={open} section={section} onSectionChange={setSection} onOpenChange={setOpen} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
