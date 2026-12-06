/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { clashPanelEn } from './clash-panel.en';
import { clashToolsEn } from './clash-tools.en';
import { clashGroupsEn } from './clash-groups.en';
import { clashQualityEn } from './clash-quality.en';

registerEnglish({ ...clashPanelEn, ...clashToolsEn, ...clashGroupsEn, ...clashQualityEn });
