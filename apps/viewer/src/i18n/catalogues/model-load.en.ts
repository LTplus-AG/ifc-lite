/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** English messages about a model that loaded only in part. */
export const modelLoadEn = {
  'modelLoad.partUnreadable': 'Part of “{model}” could not be read and is missing from the 3D view. Try opening the file again.',
  'modelLoad.shapesUnreadable': 'Some shapes of “{model}” could not be read, so there is no complete result. If an appearance preview is open, apply or cancel it first. Otherwise open the file again and repeat the check.',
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
