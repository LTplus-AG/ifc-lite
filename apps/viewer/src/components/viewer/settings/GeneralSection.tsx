/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Settings → General (#5857): theme, UI language (#9061), hover tooltips,
 * refreshing edited elements' quantities, and IFC/LandXML georeferencing
 * assumptions (off by default).
 */

import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import type { ThemePreference } from '@/lib/theme-preference';
import { Switch } from '@/components/ui/switch';
import { useEditedQuantityRefresh } from '@/hooks/useEditedQuantityRefresh';
import { SettingsChoice, SettingsGroup, SettingsRow } from './SettingsGroup';
import { LanguageSetting } from './LanguageSetting';
import { IfcFederationSettingsSlot } from '../IfcFederationAssumptionsLazy';
import { LandXmlGeorefSettingsSlot } from '../LandXmlGeorefAssumptionsLazy';

export function GeneralSection() {
  const { t } = useTranslation();
  const themePreference = useViewerStore((s) => s.themePreference);
  const setTheme = useViewerStore((s) => s.setTheme);
  const hoverTooltipsEnabled = useViewerStore((s) => s.hoverTooltipsEnabled);
  const toggleHoverTooltips = useViewerStore((s) => s.toggleHoverTooltips);
  const [updateEditedQuantities, setUpdateEditedQuantities] = useEditedQuantityRefresh();

  return (
    <div className="space-y-4">
      <SettingsGroup title={t('settings.general.appearanceTitle')}>
        <SettingsRow compactChoice label={t('settings.general.theme')}>
          <SettingsChoice<ThemePreference>
            id="settings-theme"
            label={t('settings.general.theme')}
            value={themePreference}
            options={[
              { value: 'system', label: t('settings.general.themeSystem') },
              { value: 'light', label: t('settings.general.themeLight') },
              { value: 'dark', label: t('settings.general.themeDark') },
            ]}
            onChange={setTheme}
          />
        </SettingsRow>
        <LanguageSetting />
      </SettingsGroup>
      <SettingsGroup title={t('settings.general.helpersTitle')}>
        <SettingsRow
          label={t('settings.general.hoverTooltips')}
          hint={t('settings.general.hoverTooltipsHint')}
          htmlFor="settings-hover-tooltips"
        >
          <Switch
            id="settings-hover-tooltips"
            checked={hoverTooltipsEnabled}
            onCheckedChange={() => toggleHoverTooltips()}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t('settings.general.quantitiesTitle')}>
        <SettingsRow
          label={t('settings.general.updateEditedQuantities')}
          hint={t('settings.general.updateEditedQuantitiesHint')}
          htmlFor="settings-update-edited-quantities"
        >
          <Switch
            id="settings-update-edited-quantities"
            checked={updateEditedQuantities}
            onCheckedChange={setUpdateEditedQuantities}
          />
        </SettingsRow>
      </SettingsGroup>
      <IfcFederationSettingsSlot />
      <LandXmlGeorefSettingsSlot />
    </div>
  );
}
