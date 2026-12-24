/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English messages about a model that loaded only in part, or that a run could not read as it stood. */
export const modelLoadEn = {
  'modelLoad.partUnreadable': 'Part of “{model}” could not be read and is missing from the 3D view. Try opening the file again.',
  'modelLoad.shapesUnreadable': 'Some shapes of “{model}” could not be read, so there is no complete result. If an appearance preview is open, apply or cancel it first. Otherwise open the file again and repeat the check.',
  'modelLoad.storeysKeptMoving': 'The storeys kept moving during the run, so there is no result. Run it again when they stand still.',
  'modelLoad.modelsChanged': 'The models changed during the run, so there is no result. Run it again.',
} as const;
