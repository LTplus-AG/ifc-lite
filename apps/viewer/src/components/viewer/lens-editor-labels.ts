/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Auto-color source labels used by the Lens panel. Manual rules use the
 * shared FilterGroup editor and its canonical operator labels. */
import type { TranslationKey } from '@/i18n';

export const TYPE_LABEL_KEYS: Record<string, TranslationKey> = {
  ifcType: 'lensPanel.type.ifcType',
  attribute: 'common.attribute',
  property: 'common.property',
  quantity: 'common.quantity',
  classification: 'lensPanel.type.classification',
  material: 'lensPanel.type.material',
  model: 'common.model',
  group: 'lensPanel.type.group',
};
