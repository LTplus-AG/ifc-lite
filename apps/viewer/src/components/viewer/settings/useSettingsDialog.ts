/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useLayoutEffect, useState } from 'react';
import { EVENT_OPEN_SETTINGS, SETTINGS_SECTIONS, type KeyProvider, type OpenSettingsDetail, type SettingsSection } from '@/lib/settings/open-settings';

export function useSettingsDialog() {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSection>(SETTINGS_SECTIONS[0]);
  const [provider, setProvider] = useState<KeyProvider>();
  // Chat can request a key from an earlier sibling’s passive mount effect.
  useLayoutEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<OpenSettingsDetail | undefined>).detail;
      setProvider(detail?.provider);
      setSection(detail?.section ?? SETTINGS_SECTIONS[0]);
      setOpen(true);
    };
    window.addEventListener(EVENT_OPEN_SETTINGS, onOpen);
    return () => window.removeEventListener(EVENT_OPEN_SETTINGS, onOpen);
  }, []);
  return { open, section, provider, onSectionChange: setSection, onOpenChange: setOpen };
}
