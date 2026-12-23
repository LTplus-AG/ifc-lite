/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English messages about a model that loaded only in part, or that a run could not read as it stood. */
export const modelLoadEn = {
  'modelLoad.partUnreadable': 'Part of “{model}” could not be read and is missing from the 3D view. Try opening the file again.',
  'modelLoad.shapesUnreadable': 'Some shapes of “{model}” could not be read, so there is no complete result. If an appearance preview is open, apply or cancel it first. Otherwise open the file again and try once more.',
  'modelLoad.shapesDisplaced': '“{model}” was turned, or moved to line up with another model, after it was opened from this browser’s stored copy. Its shapes would be in the wrong place, so there is no result. Open the file again on its own, leave its heading at 0, and try once more.',
  'modelLoad.shapesChanged': 'The model changed while the result was being prepared, so there is none. Try once more.',
  'modelLoad.storeysKeptMoving': 'The storeys kept moving during the run, so there is no result. Run it again when they stand still.',
  'modelLoad.modelsChanged': 'The models changed during the run, so there is no result. Run it again.',
  'modelLoad.storedReadingJob': 'Prepare model for its new position',
  'modelLoad.storedReading': 'Getting “{model}” ready for its new position…',
  'modelLoad.storedReadingCancel': 'Cancel',
  'modelLoad.storedCancelled': 'Cancelled. “{model}” stays where it was.',
  'modelLoad.storedClosed': 'Nothing was moved because “{model}” was closed or opened again in the meantime.',
  'modelLoad.storedUnreadable': '“{model}” stays where it was because some of its shapes could not be read. If an appearance preview is open, apply or cancel it first. Otherwise open the file again.',
  'modelLoad.placementChanged': 'Nothing was moved because the position of the models changed in the meantime. Please try again.',
  'modelLoad.addedModelRemoved': '“{added}” was closed again because it could not be brought into one position with the other models. {reason}',
  'modelLoad.savedPositionEndedMove': 'The unfinished move was ended because the saved position of “{model}” was restored.',
  'modelLoad.savedPositionReplaced': 'The model was moved in the meantime, and its new position is saved instead.',
  'modelLoad.savedPositionNotApplied': 'The saved position of “{model}” was not applied. {reason}',
} as const;
