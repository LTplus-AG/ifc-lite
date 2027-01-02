/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationKey, TranslationParameters } from '@/i18n';
import {
  permissionBlockKey,
  type CostAuthoringEligibility,
} from '@/lib/cost/cost-estimate-writer';

type TFunction = (key: TranslationKey, params?: TranslationParameters) => string;

/** Map a cost-authoring refusal to its localized message, or `undefined` when eligible. */
export function costAuthoringBlockMessage(
  eligibility: CostAuthoringEligibility,
  t: TFunction,
): string | undefined {
  if (eligibility.eligible) return undefined;
  switch (eligibility.reason.kind) {
    case 'ifc2x3': return t('costEstimate.empty.blockedIfc2x3');
    case 'unsupported-schema': return t('costEstimate.empty.blockedUnsupportedSchema', { schema: eligibility.reason.schema });
    case 'no-source': return t('costEstimate.empty.unavailableMessage');
    case 'no-model': return t('costEstimate.empty.loadModelTitle');
    case 'permission': return t(permissionBlockKey(eligibility.reason.denial));
  }
}
