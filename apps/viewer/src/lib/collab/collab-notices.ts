/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared-room notices in the language of the moment (#14777). */

import { localeCount } from '@/i18n';
import { getLocale, resolve } from '@/i18n/registry';

const ROOM_NOTICE_ERROR = Symbol('ifc-lite.roomNoticeError');

/** Tag an error whose message is already a user-facing notice in the active language. */
export function roomNoticeError(message: string, options?: ErrorOptions): Error {
  const error = new Error(message, options);
  Object.defineProperty(error, ROOM_NOTICE_ERROR, { value: true });
  return error;
}

export function isRoomNoticeError(error: unknown): error is Error {
  return error instanceof Error && ROOM_NOTICE_ERROR in error;
}

export const collabNotice = {
  editNotApplied: (reason: string) => resolve('notices.collab.editNotApplied', { reason }),
  entityDeleted: (id: number) => resolve('notices.collab.entityDeleted', { id }),
  newElementFailed: (path: string, reason: string) => resolve('notices.collab.newElementFailed', { path, reason }),
  newElementDataSkipped: (details: string) => resolve('notices.collab.newElementDataSkipped', { details }),
  historySkipped: () => resolve('notices.collab.historySkipped'),
  elementHistoryCleared: () => resolve('notices.collab.elementHistoryCleared'),
  historyNotShared: (direction: 'undo' | 'redo') =>
    resolve(direction === 'undo' ? 'notices.collab.undoNotShared' : 'notices.collab.redoNotShared'),
  /** `rebuilt`: the step had no way back in the model that was built again, whatever others did. */
  stepGone: (direction: 'undo' | 'redo', reason: 'changed' | 'rebuilt' = 'changed') => reason === 'rebuilt'
    ? resolve(direction === 'undo' ? 'notices.collab.undoStepRebuilt' : 'notices.collab.redoStepRebuilt')
    : resolve(direction === 'undo' ? 'notices.collab.undoStepGone' : 'notices.collab.redoStepGone'),
  editNotShared: () => resolve('notices.collab.editNotShared'),
  newElementNotShared: () => resolve('notices.collab.newElementNotShared'),
  updatedGeometryNotShared: () => resolve('notices.collab.updatedGeometryNotShared'),
  roofHistoryNotShared: (id: number, room: string, detail: string) =>
    resolve('notices.collab.roofHistoryNotShared', { id, room, detail }),
  roofNotShared: (id: number, room: string) => resolve('notices.collab.roofNotShared', { id, room }),
  noMoreElements: () => resolve('notices.collab.noMoreElements'),
  noMoreChanges: (name: string) => resolve('notices.collab.noMoreChanges', { name }),
  roomAttribute: (diagnostic: string) => resolve('notices.collab.roomAttribute', { diagnostic }),
  roomPropertyRejected: (path: string, key: string, reason: string) =>
    resolve('notices.collab.roomPropertyRejected', { path, key, reason }),
  georefHistoryCleared: () => resolve('notices.collab.georefHistoryCleared'),
  spatialInvalid: () => resolve('notices.collab.spatialInvalid'),
  spatialNotApplied: () => resolve('notices.collab.spatialNotApplied'),
  relayUnconfirmed: () => resolve('notices.collab.relayUnconfirmed'),
  shareIncomplete: () => resolve('notices.collab.shareIncomplete'),
  surfacesNotLoaded: (count: number) =>
    resolve('notices.collab.surfacesNotLoaded', localeCount(getLocale(), count)),
  textureTooLarge: () => resolve('notices.collab.textureTooLarge'),
  textureSurfacesNotShared: (message: string, count: number) =>
    resolve('notices.collab.textureSurfacesNotShared', { message, ...localeCount(getLocale(), count) }),
  seedPartialFailed: (failed: number, attempted: number) =>
    resolve('notices.collab.seedPartialFailed', { failed, attempted, ...localeCount(getLocale(), failed) }),
  seedPartialMissing: (missing: number, offered: number) =>
    resolve('notices.collab.seedPartialMissing', { missing, offered, ...localeCount(getLocale(), missing) }),
  seedRefused: () => resolve('notices.collab.seedRefused'),
  seedFailed: () => resolve('notices.collab.seedFailed'),
  seedReleased: () => resolve('notices.collab.seedReleased'),
  seedNone: () => resolve('notices.collab.seedNone'),
  joinerNoUpload: () => resolve('notices.collab.joinerNoUpload'),
  joinerNotDownloaded: () => resolve('notices.collab.joinerNotDownloaded'),
  sourceTooLarge: () => resolve('notices.collab.sourceTooLarge'),
  roomSourceInvalid: () => resolve('notices.collab.roomSourceInvalid'),
  roomSourceTooLarge: () => resolve('notices.collab.roomSourceTooLarge'),
  roomSourceUnverified: () => resolve('notices.collab.roomSourceUnverified'),
  roomSourceMismatch: () => resolve('notices.collab.roomSourceMismatch'),
  roomExtractedTooLarge: () => resolve('notices.collab.roomExtractedTooLarge'),
  roomSidecarTooLarge: () => resolve('notices.collab.roomSidecarTooLarge'),
  roomSourceHashInvalid: () => resolve('notices.collab.roomSourceHashInvalid'),
  roomSourceNotLoaded: () => resolve('notices.collab.roomSourceNotLoaded'),
  roomSourceUnavailable: () => resolve('notices.collab.roomSourceUnavailable'),
  roomSourceUnavailableWithError: (detail: string) =>
    resolve('notices.collab.roomSourceUnavailableWithError', { detail }),
};
