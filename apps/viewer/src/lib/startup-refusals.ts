/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refusals that code of the first load can raise (#14777). Its catalogue is part of
 * the first load, so keep it small; everything else belongs to ./feature-refusals.ts.
 */

import { registerEnglish } from '@/i18n/registry';
import { startupRefusalsEn } from '@/i18n/catalogues/startup-refusals.en';
import { failedEdit, refusal, type FailedResult, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(startupRefusalsEn);

type Tail = keyof typeof startupRefusalsEn extends `featureRefusal.${infer Key}` ? Key : never;

export const startupRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal => refusal(`featureRefusal.${key}`, params);

/** The same for the features that report `{ ok: false, error }`. */
export const startupFailure = (key: Tail, params?: RefusalMessage['params']): FailedResult =>
  ({ ok: false, ...failedEdit(startupRefusal(key, params)) });
