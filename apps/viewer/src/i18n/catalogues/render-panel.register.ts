/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { ifcrenderEn } from './ifcrender.en';
import { renderPanelEn } from './render-panel.en';

// Imported by the lazily loaded Render panel (#12386), so its strings are not in the eager bundle.
registerEnglish({ ...renderPanelEn, ...ifcrenderEn });
