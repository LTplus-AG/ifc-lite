/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Refusals of the large-file streaming and script import code (#14777), with the catalogue they are written in. */

import { registerEnglish } from '@/i18n/registry';
import { storageRefusalsEn } from '@/i18n/catalogues/storage-refusals.en';
import { refusal, RefusalError, type Refusal, type RefusalMessage } from '../refusal';

registerEnglish(storageRefusalsEn);

type StorageRefusalKey = keyof typeof storageRefusalsEn;

export const browserStorageRefusal = (key: StorageRefusalKey, params?: RefusalMessage['params']): Refusal => refusal(key, params);

export const browserStorageRefusalError = (key: StorageRefusalKey, params?: RefusalMessage['params']): RefusalError =>
  new RefusalError(refusal(key, params));
