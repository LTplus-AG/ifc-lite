/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { appearancePanelEn } from './appearance-panel.en';
import { appearanceWorkflowsEn } from './appearance-workflows.en';
import { appearancePickersEn } from './appearance-pickers.en';
import { appearanceAssignmentListEn } from './appearance-assignment-list.en';
import { appearanceAssignmentMembersEn } from './appearance-assignment-members.en';

registerEnglish({ ...appearancePanelEn, ...appearanceWorkflowsEn, ...appearancePickersEn, ...appearanceAssignmentListEn, ...appearanceAssignmentMembersEn });
