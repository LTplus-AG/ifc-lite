/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ArrowLeft } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { useTranslation } from '@/i18n';
import { useSelectionBack } from './selection-back';

/** The arrow beside the element name that returns to the previous selection (#14722). */
export function SelectionBackButton() {
  const { t } = useTranslation();
  const goBack = useSelectionBack();
  if (!goBack) return null;
  return (
    <IconButton label={t('properties.panel.backToPreviousSelection')} size="icon-2xs" className="-ml-1.5 -my-0.5 shrink-0" onClick={goBack}>
      <ArrowLeft />
    </IconButton>
  );
}
