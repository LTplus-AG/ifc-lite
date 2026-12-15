/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `verifyRoomToken` refuses a token issued further in the future than the
 * clock tolerance, the bound room-token.test.ts does not cover: it checks the
 * expiry edge only. Pinned on both sides of the default 30 s tolerance.
 */

import { describe, expect, it } from 'vitest';
import { signRoomToken, verifyRoomToken } from '../src/room-token.js';

const SECRET = 'test-secret-do-not-use-in-prod';
const NOW_MS = 1_800_000_000_000;
const at = (offsetSec: number) => () => NOW_MS + offsetSec * 1000;

describe('verifyRoomToken — issued-at in the future', () => {
  it('rejects a token issued 31 s ahead, past the 30 s tolerance', () => {
    const token = signRoomToken({ roomId: 'm/abc', role: 'viewer', secret: SECRET, now: at(31) });
    expect(verifyRoomToken(token, { secret: SECRET, now: at(0) })).toBeNull();
  });

  it('accepts a token issued 30 s ahead, inside the tolerance', () => {
    const token = signRoomToken({ roomId: 'm/abc', role: 'viewer', secret: SECRET, now: at(30) });
    expect(verifyRoomToken(token, { secret: SECRET, now: at(0) })?.room).toBe('m/abc');
  });
});
