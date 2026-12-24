/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English messages about a model that loaded only in part, or that a run could not read as it stood. */
export const modelLoadEn = {
  'modelLoad.partUnreadable': 'Part of “{model}” could not be read and is missing from the 3D view. Try opening the file again.',
  'modelLoad.shapesUnreadable': 'Some shapes of “{model}” could not be read, so there is no complete result. If an appearance preview is open, apply or cancel it first. Otherwise open the file again and try once more.',
  'modelLoad.storedGeometryUnavailable': 'The stored geometry of the model could not be read. Try opening the file again.',
  'modelLoad.shapesDisplaced': '“{model}” was turned, or moved to line up with another model, after it was opened from this browser’s stored copy. Its shapes would be in the wrong place, so there is no result. Open the file again on its own, leave its heading at 0, and try once more.',
  'modelLoad.shapesChanged': 'The model changed while the result was being prepared, so there is none. Try once more.',
  'modelLoad.noDaylight': 'The lighting has no daylight. {reason}',
  'modelLoad.storeysKeptMoving': 'The storeys kept moving during the run, so there is no result. Run it again when they stand still.',
  'modelLoad.modelsChanged': 'The models changed during the run, so there is no result. Run it again.',
} as const;
