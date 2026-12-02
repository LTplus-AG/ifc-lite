/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Monitor, Moon, Sun } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { THEME_PREFERENCES, type ThemePreference } from '@/lib/theme-preference';

const ICON = { system: Monitor, light: Sun, dark: Moon } as const;
const LABEL: Record<ThemePreference, TranslationKey> = {
  system: 'settings.general.themeSystem',
  light: 'settings.general.themeLight',
  dark: 'settings.general.themeDark',
};
const TOOLTIP: Record<ThemePreference, TranslationKey> = {
  system: 'ribbon.themeMenuSystemTooltip',
  light: 'ribbon.themeMenuLightTooltip',
  dark: 'ribbon.themeMenuDarkTooltip',
};

function isThemePreference(value: string): value is ThemePreference {
  return (THEME_PREFERENCES as readonly string[]).includes(value);
}

/**
 * The header's one theme control: a monochrome icon button that opens
 * System / Light / Dark, the brand's three values (`ifclite-theme`). The icon
 * shows the stored preference, so "System" stays visible even when it
 * currently resolves to the same theme as a pinned choice would; the
 * accessible name (and tooltip) says it in words: "Theme: follows the system".
 */
export function ThemeSwitch() {
  const { t } = useTranslation();
  const preference = useViewerStore((s) => s.themePreference);
  const setTheme = useViewerStore((s) => s.setTheme);
  const Icon = ICON[preference];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton size="icon-xs" label={t(TOOLTIP[preference])} data-theme-switch={preference}>
          <Icon aria-hidden="true" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={preference} onValueChange={(value) => { if (isThemePreference(value)) setTheme(value); }}>
          {THEME_PREFERENCES.map((value) => {
            const ItemIcon = ICON[value];
            return (
              <DropdownMenuRadioItem key={value} value={value} className="gap-2">
                <ItemIcon className="h-3.5 w-3.5" aria-hidden="true" />
                {t(LABEL[value])}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
