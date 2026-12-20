/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseRoomTokenFields } from '../src/room-token-fields.js';

const hs256 = JSON.stringify({ alg: 'HS256', kid: 'rotation-key' });
const payload = JSON.stringify({ room: 'm/abc', role: 'viewer' });

describe('room token JSON validation (#13796)', () => {
  it.each(['null', '[]', '42', '"text"'])('rejects %s as either JSON field', (json) => {
    expect(parseRoomTokenFields(json, payload)).toBeNull();
    expect(parseRoomTokenFields(hs256, json)).toBeNull();
  });

  it.each([
    { alg: 'none' },
    { alg: 'HS512' },
    {},
    { alg: 256 },
  ])('rejects an unsupported algorithm in %j', (header) => {
    expect(parseRoomTokenFields(JSON.stringify(header), payload)).toBeNull();
  });

  it('preserves the key ID and claims for a supported header', () => {
    expect(parseRoomTokenFields(hs256, payload)).toEqual({
      kid: 'rotation-key',
      claims: { room: 'm/abc', role: 'viewer' },
    });
  });
});
