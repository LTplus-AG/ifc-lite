/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifcx-param#3 (W1.21): a baked node is addressed by its content, so two different
 * payloads produced at one body key (a local cache key) get two paths.
 *
 * Rules: LTplus-AG/ifcx-param spec/hashes-records.md. Pinned digests, paths and the
 * body key preimage are copied from its spec/vectors at eda70e1.
 *
 * ifc-lite has no outputDigest or baked path function yet, so `digest` and `bakedPath`
 * below state the spec's rule over the real canonicaliser and `uuidV5`. Point the test
 * at the production derivation once there is one.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
// By source path: a manifest dependency would make this test-only change a production one.
import { uuidV5 } from '../../../encoding/src/uuid-v5.js';
import { jcsCanonicalBytes } from './jcs.js';

/** `sha256-<hex>` over the RFC 8785 bytes of a preimage. */
function digest(preimage: unknown): string {
  return `sha256-${createHash('sha256').update(jcsCanonicalBytes(preimage)).digest('hex')}`;
}

// RFC 4122 URL namespace, then the identity namespace of spec/transforms-identity.md.
const IDENTITY_NS = uuidV5('6ba7b811-9dad-11d1-80b4-00c04fd430c8', 'urn:ifcx-param:identity:1');

/** A baked node's own attributes (without the marker) and own `inherits` map. */
interface Payload {
  attributes: Record<string, unknown>;
  inherits: Record<string, string>;
}

function bakedPath(payload: Payload): string {
  return uuidV5(IDENTITY_NS, `baked/${digest(payload)}`);
}

const points = [[0, 0, 0], [0.5, 0, 0], [0, 0.5, 0], [0, 0, 0.5]];
const faceVertexIndices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
const mesh = (indices: number[]) => ({ 'usd::usdgeom::mesh': { points, faceVertexIndices: indices } });

const tetrahedron: Payload = { attributes: mesh(faceVertexIndices), inherits: {} };

describe('baked node path (ifcx-param#3, W1.21)', () => {
  it('matches the spec vectors for the identity namespace, body key and baked paths', () => {
    assert.strictEqual(IDENTITY_NS, '6694cf7f-4e93-5e1a-b699-8a6a365d411b');

    // vectors/hashes.json outputDigest: "no inherits gives {}"
    assert.strictEqual(digest(tetrahedron), 'sha256-81f6994392cc31a358fa95a942764b6416ddd5e708536106de8124c1f93cb891');
    assert.strictEqual(bakedPath(tetrahedron), 'a9fcef57-2136-5294-a0b8-c775cdd873a2');

    // vectors/hashes.json bodyKey: "basin B600 Body"
    const bodyKey = digest({
      v: 'ifcx-param-body/1',
      language: 'ifcx-param/1.0',
      definition: 'sha256-e08688b8bb2fff3980af2d77196ddd1ec546345eca533ab52c58eba097872f07',
      uses: {},
      packages: {},
      representation: 'Body',
      values: {
        bowlHeight: 0.16,
        depth: 0.45,
        material: 'a243b7a1-718b-572d-82be-88907b548174',
        tailLength: 0.3,
        wasteDiameter: 0.032,
        width: 0.6,
      },
      context: {},
      cuts: [],
    });
    assert.strictEqual(bodyKey, 'sha256-9cb503a8140f12f4b14f0aafbbc0bfe993cc79c37cd548bd6fcaa768c0974463');
  });

  // The body key is not an input to the path, so different outputs at one key are
  // different nodes and cannot overwrite each other.
  it('gives two payloads at one body key different paths', () => {
    // Same surface, first triangle started at another corner. Meshes are not
    // conformance values, so two evaluators may differ like this at one body key.
    const rotated: Payload = { attributes: mesh([2, 1, 0, ...faceVertexIndices.slice(3)]), inherits: {} };
    assert.notStrictEqual(digest(rotated), digest(tetrahedron));
    assert.notStrictEqual(bakedPath(rotated), bakedPath(tetrahedron));

    // vectors/hashes.json outputDigest: "an inherited material edge is in the preimage, ..."
    const steel: Payload = { ...tetrahedron, inherits: { material: 'material-steel' } };
    assert.strictEqual(digest(steel), 'sha256-3672d6ecdf0cb9ca791c4aa77a8f4ea2e65f955322558046a9fc805303e4178b');
    assert.strictEqual(bakedPath(steel), 'b3d767da-8422-5bbf-9e4a-28ccf4947fa6');
  });

  it('gives equal payloads equal paths, whatever their member order', () => {
    const reordered: Payload = {
      inherits: {},
      attributes: { 'usd::usdgeom::mesh': { faceVertexIndices, points } },
    };
    assert.strictEqual(bakedPath(reordered), bakedPath(tetrahedron));
  });
});
