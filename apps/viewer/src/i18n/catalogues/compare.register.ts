/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { comparePanelEn } from './compare-panel.en';
import { compareAnalysisEn } from './compare-analysis.en';
import { compareKeyPropertyEn } from './compare-key-property.en';

registerEnglish({ ...comparePanelEn, ...compareAnalysisEn, ...compareKeyPropertyEn });
