/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { NotBuiltError } from '../src/errors.js';

/**
 * A promise of the design that nobody has built yet. The test holds the finished promise and has to fail today, and for
 * the right reason: `missing` is the call that isn't built. Any other failure, another missing call, or a pass is red.
 * Whoever builds it changes `openGap(promise, missing, …)` to `it(promise, …)`. If the next missing piece belongs to
 * somebody else, put its name there instead.
 */
export function openGap(promise: string, missing: string, test: () => Promise<void>): void {
  it(`OPEN: ${promise}`, async () => {
    const outcome = await test().then(() => null, (error: unknown) => error);
    expect(outcome, 'This gap is closed: change `openGap` to `it`.').not.toBeNull();
    expect(outcome).toBeInstanceOf(NotBuiltError);
    expect((outcome as NotBuiltError).call).toBe(missing);
  });
}
