/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { modelInspectorEn } from './model-inspector.en';
import { profileSectionEn } from './profile-section.en';
import { changeSetsEn } from './change-sets.en';

registerEnglish({ ...modelInspectorEn, ...profileSectionEn, ...changeSetsEn });
