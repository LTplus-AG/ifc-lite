/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { saveRegistryEnabled, useRegistryEnabled } from '@/lib/features/registry';
import { SettingsRow } from './SettingsGroup';

export function FeatureFlagsSection() {
  const { t } = useTranslation();
  const enabled = useRegistryEnabled();
  return (
    <div className="rounded-md border p-3">
      <SettingsRow
        label={t('settings.featureFlags.ociRegistry')}
        hint={t('settings.featureFlags.ociRegistryHint')}
        htmlFor="settings-oci-registry"
      >
        <Switch
          id="settings-oci-registry"
          checked={enabled}
          onCheckedChange={(checked) => {
            if (!saveRegistryEnabled(checked)) toast.error(t('settings.featureFlags.saveFailed'));
          }}
        />
      </SettingsRow>
    </div>
  );
}
