/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lazy half of saved views, behind ONE dynamic import in the eager bridge:
 * every `import()` site in an eager chunk carries its own preload list.
 */

export { applyHostView, applyHostViewAfterLoad } from './host-view-apply';
export { captureHostView } from './host-view-capture';
export { runSaveHostView } from './host-view-save-command';
