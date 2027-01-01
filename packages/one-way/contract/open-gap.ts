/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { NotBuiltError } from '../src/errors.js';

/**
 * A promise of the design that nobody has built yet. The test holds the finished promise and has to fail today, and for
 * the right reason: the call isn't built. Any other failure, or a pass, is red. Whoever builds it changes `openGap` to `it`.
 */
export function openGap(promise: string, test: () => Promise<void>): void {
  it(`OPEN: ${promise}`, async () => {
    const outcome = await test().then(() => null, (error: unknown) => error);
    expect(outcome, 'This gap is closed: change `openGap` to `it`.').not.toBeNull();
    expect(outcome).toBeInstanceOf(NotBuiltError);
  });
}
