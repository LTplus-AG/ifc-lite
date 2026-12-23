/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Refusals of the element-editing code (#14777), with the catalogue they are written in. */

import { registerEnglish } from '@/i18n/registry';
import { editRefusalsEn } from '@/i18n/catalogues/edit-refusals.en';
import { refusal, RefusalError, type FailedEdit, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(editRefusalsEn);

type EditRefusalKey = keyof typeof editRefusalsEn;

export const editRefusal = (key: EditRefusalKey, params?: RefusalMessage['params']): Refusal => refusal(key, params);

export const editRefusalError = (key: EditRefusalKey, params?: RefusalMessage['params']): RefusalError =>
  new RefusalError(refusal(key, params));

/** For the `editRefusal.*` sentences: importing them from here is what loads the catalogue. */
export { quotedRefusalError } from './refusal';
