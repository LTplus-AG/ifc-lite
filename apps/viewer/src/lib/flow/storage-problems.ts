/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Refusal } from '../refusal';

/**
 * Why a workflow, or the values typed into it, were not kept in the browser
 * (#14911). The store loads with the viewer and the catalogue with the Flow
 * panel, so the English stands here too; a test holds the two together.
 */
export const flowStorageProblems = {
  unsaved: { reason: 'Workflow is available in memory, but browser storage refused the save.', message: { labelKey: 'workflowRefusal.storage.unsaved' } },
  notDeleted: { reason: 'Browser storage could not record the deletion, so the workflow is kept.', message: { labelKey: 'workflowRefusal.storage.notDeleted' } },
  saveSize: { reason: 'Workflow exceeds the 500 KB save limit. Use external file slots for large definitions.', message: { labelKey: 'workflowRefusal.storage.saveSize' } },
  importSize: { reason: 'Workflow exceeds the 500 KB import limit. Use external file slots for large definitions.', message: { labelKey: 'workflowRefusal.storage.importSize' } },
  valuesSize: { reason: 'Player values exceed the storage limit.', message: { labelKey: 'workflowRefusal.storage.valuesSize' } },
} as const satisfies Record<string, Refusal>;
