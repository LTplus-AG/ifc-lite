/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { idsPanelEn } from './ids-panel.en';
import { idsStudioEn } from './ids-studio.en';
import { validationPanelEn } from './validation-panel.en';
import { validationEditorEn } from './validation-editor.en';
import { manualValidationEn } from './manual-validation.en';

registerEnglish({ ...idsPanelEn, ...idsStudioEn, ...validationPanelEn, ...validationEditorEn, ...manualValidationEn });
