/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeRevisionPin } from './revision-pin-schema.js';

test('#13379 decodeRevisionPin reconstructs typed pins, strips extra keys, isolates copies, and rejects array entries', () => {
  const rawAssociation = { revision: 'rev-1', modelId: 'm1', modelName: 'arch.ifc', fingerprint: 'sha-1', extra: 'drop-me' };
  const rawModel = { id: 'm1', fingerprint: null, injected: true };
  const rawPin = {
    capturedAt: '2026-12-17T00:00:00.000Z',
    associations: [rawAssociation],
    models: [rawModel],
    unexpected: 'drop-root',
  };

  const decoded = decodeRevisionPin(rawPin);
  assert.deepEqual(decoded, {
    capturedAt: '2026-12-17T00:00:00.000Z',
    associations: [{ revision: 'rev-1', modelId: 'm1', modelName: 'arch.ifc', fingerprint: 'sha-1' }],
    models: [{ id: 'm1', fingerprint: null }],
  });
  assert.equal('unexpected' in decoded!, false);
  assert.equal('extra' in decoded!.associations[0], false);
  assert.equal('injected' in decoded!.models[0], false);

  decoded!.associations[0].modelName = 'mutated.ifc';
  assert.equal(rawAssociation.modelName, 'arch.ifc');

  const arrayModel = Object.assign([], { id: 'm1', fingerprint: null });
  assert.equal(decodeRevisionPin({ capturedAt: '2026-12-17T00:00:00.000Z', associations: [], models: [arrayModel] }), null);

  const arrayAssociation = Object.assign([], { revision: 'r1', modelId: 'm1', modelName: 'a.ifc', fingerprint: null });
  assert.equal(decodeRevisionPin({ capturedAt: '2026-12-17T00:00:00.000Z', associations: [arrayAssociation], models: [] }), null);

  assert.equal(decodeRevisionPin(null), null);
  assert.equal(decodeRevisionPin([]), null);
  assert.equal(decodeRevisionPin({ capturedAt: 123, associations: [], models: [] }), null);
  assert.equal(decodeRevisionPin({ capturedAt: 't', associations: [{ revision: 'r', modelId: 'm', modelName: 'a', fingerprint: 42 }], models: [] }), null);
});
