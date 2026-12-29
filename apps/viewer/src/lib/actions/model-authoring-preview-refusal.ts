/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Refusal } from '@/lib/refusal';
import type { AuthoringRowStatus } from './model-authoring-preview-types';
export class AuthoringRefusal extends Error {
  readonly refusal: Refusal;
  /** A string is a reason that only exists in English. */
  constructor(readonly status: AuthoringRowStatus, why: string | Refusal) {
    const refusal = typeof why === 'string' ? { reason: why } : why;
    super(refusal.reason);
    this.refusal = refusal;
  }
}
