/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Refusals outside element editing (#14777), with the catalogue they are written in.
 * Code of the first load must not import this module: use ./startup-refusals.ts there.
 */

import { registerEnglish } from '@/i18n/registry';
import { featureRefusalsEn } from '@/i18n/catalogues/feature-refusals.en';
import { failedEdit, refusal, type FailedResult, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(featureRefusalsEn);

type Tail = keyof typeof featureRefusalsEn extends `featureRefusal.${infer Key}` ? Key : never;

export const featureRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal => refusal(`featureRefusal.${key}`, params);

/** The same for the features that report `{ ok: false, error }`. */
export const featureFailure = (key: Tail, params?: RefusalMessage['params']): FailedResult =>
  ({ ok: false, ...failedEdit(featureRefusal(key, params)) });
