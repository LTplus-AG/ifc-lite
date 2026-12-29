/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * #14200: `SpacePlateHandle.addFace` refuses a room outline over the corner
 * limit with the error the edits throw, named `TooManyVertices`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** `MAX_FACE_VERTICES` of the space plate. */
const LIMIT = 16384;

export async function runRoomCornerLimitContract(test, rootDir) {
  const bundle = join(rootDir, 'packages/wasm/pkg-extras/ifc-lite-extras');
  const extras = await import(`${pathToFileURL(`${bundle}.js`).href}?room-corner-limit`);
  extras.initSync({ module: readFileSync(`${bundle}_bg.wasm`) });
  test('SpacePlateHandle.addFace names the corner limit it refuses at (#14200)', () => {
    const none = new Float64Array(0);
    const plate = new extras.SpacePlateHandle(none, new Int32Array(0), none, 0, 0);
    try {
      assert.throws(() => plate.addFace(new Float64Array(2 * (LIMIT + 1)), -1),
        { name: 'TooManyVertices', message: new RegExp(String(LIMIT)) });
      assert.equal(plate.roomCount, 0, 'a refused outline makes no room');
    } finally { plate.free(); }
  });
}
