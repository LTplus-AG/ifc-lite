/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy refusal helper for Gaussian capture failures, IDS BCF viewpoints,
 * and edited-model information checks (#14777). Must never be imported by
 * startup chunks or decode workers.
 */

import { registerEnglish } from '@/i18n/registry';
import { captureValidationRefusalsEn } from '@/i18n/catalogues/capture-validation-refusals.en';
import { refusal, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(captureValidationRefusalsEn);

type Tail = keyof typeof captureValidationRefusalsEn extends `captureValidationRefusal.${infer Key}` ? Key : never;

export const captureValidationRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal =>
  refusal(`captureValidationRefusal.${key}`, params);
