/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ClashSeverity } from '@ifc-lite/clash';
import type { TranslationKey } from '@/i18n';

/** Most severe first. */
export const SEVERITY_ORDER: ClashSeverity[] = ['critical', 'major', 'minor', 'info'];

/** Each clash severity's label and dot colour in the clash panel. */
export const SEVERITY: Record<ClashSeverity, { labelKey: TranslationKey; color: string }> = {
  critical: { labelKey: 'clashPanel.severity.critical', color: '#f7768e' }, major: { labelKey: 'clashPanel.severity.major', color: '#ff9e64' },
  minor: { labelKey: 'clashPanel.severity.minor', color: '#e0af68' }, info: { labelKey: 'clashPanel.severity.info', color: '#7aa2f7' },
};
