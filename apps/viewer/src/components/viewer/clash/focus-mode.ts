/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationKey } from '@/i18n';
import { CLASH_FOCUS_MODES, type ClashFocusMode } from '@/store/slices/clashSlice.types';

/** Each on-select focus mode's button label and tooltip. Keyed by mode, so a
 *  mode added to `CLASH_FOCUS_MODES` fails to compile here until it has both. */
const FOCUS_MODE_LABEL = {
  highlight: { labelKey: 'clashPanel.focusMode.highlightLabel', tipKey: 'clashPanel.focusMode.highlightTooltip' },
  isolate: { labelKey: 'common.isolate', tipKey: 'clashPanel.focusMode.isolateTooltip' },
  ghost: { labelKey: 'clashPanel.focusMode.ghostLabel', tipKey: 'clashPanel.focusMode.ghostTooltip' },
} satisfies Record<ClashFocusMode, { labelKey: TranslationKey; tipKey: TranslationKey }>;

/** The on-select buttons, in the slice's mode order. */
export const FOCUS_MODE_BUTTONS = CLASH_FOCUS_MODES.map((mode) => ({ mode, ...FOCUS_MODE_LABEL[mode] }));
