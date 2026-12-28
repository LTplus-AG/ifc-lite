/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UseTranslationResult } from '@/i18n/useTranslation';
import { refusal, shownRefusal, type RefusalMessage } from '@/lib/refusal';

/** Whether native quantities could be read; `reason` is the reader's English, `message` the viewer's own. */
export interface QuantityCoverage {
  readonly status: 'available' | 'unavailable';
  readonly reason: string | null;
  readonly message?: RefusalMessage;
}

export function coverageReason(t: UseTranslationResult['t'], coverage: Pick<QuantityCoverage, 'reason' | 'message'> | undefined): string {
  return shownRefusal(coverage?.reason
    ? { reason: coverage.reason, message: coverage.message }
    : refusal('zonesPanel.volumeBreakdown.reason.unverified'), t);
}
