/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Settings (#5857): the one home for viewer preferences, one section per
 * topic. `SettingsDialogHost` is mounted once by `ViewerLayout` and opens on
 * `openSettings(section?)` (see `lib/settings/open-settings.ts`).
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { captureUnavailableChunk } from '@/lib/lazy-chunk';
import {
  EVENT_OPEN_SETTINGS,
  SETTINGS_SECTIONS,
  type OpenSettingsDetail,
  type SettingsSection,
} from '@/lib/settings/open-settings';
import { isFeatureEnabled } from '@/lib/features';
import { isRegistryAvailable } from '@/lib/features/registry';
import { ensureViewerRuntime } from '@/sdk/extension-host-context';

const SECTION_LABELS: Record<SettingsSection, TranslationKey> = {
  general: 'settings.sections.general',
  display: 'settings.sections.display',
  performance: 'settings.sections.performance',
  privacy: 'settings.sections.privacy',
  collaboration: 'settings.sections.collaboration',
  'feature-flags': 'settings.sections.feature-flags',
};

type Sections = typeof import('./SettingsSectionBodies')['settingsSectionBodies'];
let loadedSections: Sections | undefined;
let pendingSections: Promise<Sections> | undefined;

function loadSections(): Promise<Sections> {
  return pendingSections ??= Promise.all([
    import('./SettingsSectionBodies'),
    ensureViewerRuntime(),
  ]).then(([{ settingsSectionBodies }]) =>
    loadedSections = settingsSectionBodies);
}

export function preloadSettingsSections(): void {
  void loadSections().catch((error: unknown) => captureUnavailableChunk(error));
}

type SectionsLoad = { sections: Sections } | { error: unknown };

function SettingsSectionBody({ id }: { id: SettingsSection }) {
  const { t } = useTranslation();
  const [load, setLoad] = useState<SectionsLoad | null>(() => loadedSections ? { sections: loadedSections } : null);
  useEffect(() => {
    if (load) return;
    let mounted = true;
    void loadSections().then(
      sections => { if (mounted) setLoad({ sections }); },
      error => { if (mounted) setLoad({ error }); },
    );
    return () => { mounted = false; };
  }, [load]);
  if (!load) return <output className="text-sm text-muted-foreground">{t('shellChrome.statusBar.loadingFallback')}</output>;
  if ('error' in load) throw load.error;
  const Body = load.sections[id];
  return <Body />;
}

export interface SettingsDialogProps {
  open: boolean;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onOpenChange: (open: boolean) => void;
}

/** Tailwind's `sm` breakpoint, in the same unit Tailwind uses (`40rem`): below
 *  it the section list is a horizontal strip, so arrow keys follow its
 *  orientation. A `rem` in a media query follows the browser's default font
 *  size, as the CSS does; a px query would disagree between 640 and 800 px at
 *  a 20 px default (#8802 review). */
const SM_QUERY = '(min-width: 40rem)';

function subscribeSm(onChange: () => void): () => void {
  const query = window.matchMedia?.(SM_QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

function isSmViewport(): boolean {
  return window.matchMedia?.(SM_QUERY).matches ?? true;
}

/**
 * Phone (below `sm`, #8802): the sections are one horizontally scrolling tab
 * strip under the header, each tab a 44 px target, the selected one in the
 * R4 active state, and the edge that hides more tabs fades (`TabsList
 * scrollable`). Its classes carry `!` so they win over the theme rules that
 * repaint every `[data-state="active"]` in dark.
 * Desktop keeps the vertical side list.
 */
const TAB_LIST_CLASS = 'flex h-auto w-full shrink-0 justify-start gap-1 rounded-none border-b bg-transparent px-3 py-1.5 sm:w-40 sm:flex-col sm:items-stretch sm:overflow-visible sm:border-b-0 sm:p-0';
const TAB_TRIGGER_CLASS = 'min-h-11 shrink-0 justify-start px-3 data-[state=active]:font-medium data-[state=active]:shadow-none max-sm:data-[state=active]:bg-active-surface! max-sm:data-[state=active]:text-active! max-sm:data-[state=active]:ring-1 max-sm:data-[state=active]:ring-inset max-sm:data-[state=active]:ring-active-border sm:min-h-0 sm:whitespace-normal sm:text-left sm:data-[state=active]:bg-muted sm:data-[state=active]:text-foreground';

/**
 * Desktop keeps a steady height across sections: the 20rem body floor it had
 * before, plus the 67 px header and the 2 px border. The floor sits on the
 * dialog and is capped at the dialog's own viewport limit. A floor on the body
 * could outgrow a short window and push the body's end past the dialog's
 * clipped bottom (#8802 review).
 */
const DIALOG_CLASS = 'max-w-2xl gap-0 p-0 sm:min-h-[min(calc(20rem+69px),calc(100dvh-2rem))]';

export function SettingsDialog({ open, section, onSectionChange, onOpenChange }: SettingsDialogProps) {
  const { t } = useTranslation();
  const wide = useSyncExternalStore(subscribeSm, isSmViewport, () => true);
  const sections = SETTINGS_SECTIONS.filter((id) => {
    if (id === 'collaboration') return isFeatureEnabled('collab.sessions');
    if (id === 'feature-flags') return isRegistryAvailable();
    return true;
  });
  const active = sections.includes(section) ? section : sections[0];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollBody className={DIALOG_CLASS} data-settings-dialog>
        <div className="shrink-0 border-b px-5 pb-3 pt-5">
          <DialogTitle>{t('settings.title')}</DialogTitle>
          <DialogDescription className="text-xs">{t('settings.description')}</DialogDescription>
        </div>
        <Tabs
          orientation={wide ? 'vertical' : 'horizontal'}
          value={active}
          onValueChange={(value) => { const next = SETTINGS_SECTIONS.find((id) => id === value); if (next) onSectionChange(next); }}
          className="flex min-h-0 flex-1 flex-col sm:flex-row sm:gap-4 sm:px-5 sm:pb-5 sm:pt-3"
        >
          <TabsList scrollable className={TAB_LIST_CLASS}>
            {sections.map((id) => (
              <TabsTrigger key={id} value={id} className={TAB_TRIGGER_CLASS}>
                {t(SECTION_LABELS[id])}
              </TabsTrigger>
            ))}
          </TabsList>
          {sections.map((id) => {
            return (
              <DialogBody key={id} asChild>
                <TabsContent value={id} className="mt-0 min-w-0 px-5 pb-5 pt-3 sm:max-h-[60vh] sm:p-0">
                  <ChunkErrorBoundary label="Settings">
                    <SettingsSectionBody id={id} />
                  </ChunkErrorBoundary>
                </TabsContent>
              </DialogBody>
            );
          })}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** The mounted instance: opens on `openSettings()`, on the section it names. */
export function SettingsDialogHost() {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSection>(SETTINGS_SECTIONS[0]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const requested = (e as CustomEvent<OpenSettingsDetail | undefined>).detail?.section;
      setSection(requested ?? SETTINGS_SECTIONS[0]);
      setOpen(true);
    };
    window.addEventListener(EVENT_OPEN_SETTINGS, onOpen);
    return () => window.removeEventListener(EVENT_OPEN_SETTINGS, onOpen);
  }, []);
  return <SettingsDialog open={open} section={section} onSectionChange={setSection} onOpenChange={setOpen} />;
}
