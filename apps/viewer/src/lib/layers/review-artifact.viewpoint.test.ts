/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readBCF } from '@ifc-lite/bcf';
import type { RegistryReviewSummary } from './registry-client';
import { layerReviewArtifact } from './review-artifact';

function reviewWithViewpoint(viewpoint: Record<string, unknown>): RegistryReviewSummary {
  return {
    id: 'review-0001',
    layerId: 'blake3:abc',
    into: 'main',
    reviewers: [],
    status: 'open',
    openedAt: '2026-01-01T00:00:00Z',
    topics: [{
      guid: '6a1f4a4e-5b3a-4c39-9a51-0d7f3c2b1a10',
      title: 'Wall clash',
      entity: 'site/wall-1',
      createdAt: '2026-01-01T00:00:00Z',
      author: 'alice@example.com',
      viewpoint,
    }],
  };
}

describe('layerReviewArtifact viewpoint validation', () => {
  it('round-trips a valid serialized perspective viewpoint with components and clipping planes', async () => {
    const viewpoint = {
      guid: '11111111-2222-4333-8444-555555555555',
      perspectiveCamera: {
        cameraViewPoint: { x: 1, y: 2, z: 3 },
        cameraDirection: { x: 0, y: 0, z: -1 },
        cameraUpVector: { x: 0, y: 1, z: 0 },
        fieldOfView: 60,
      },
      clippingPlanes: [{ location: { x: 0, y: 1, z: 0 }, direction: { x: 0, y: -1, z: 0 } }],
      lines: [{ startPoint: { x: 0, y: 0, z: 0 }, endPoint: { x: 1, y: 1, z: 1 } }],
      components: {
        selection: [{ ifcGuid: '2O2Fr$t4X7Zf8NOew3FNr2' }],
        visibility: {
          defaultVisibility: true,
          exceptions: [{ ifcGuid: '3O2Fr$t4X7Zf8NOew3FNr3' }],
          viewSetupHints: { spacesVisible: false, openingsVisible: true },
        },
        coloring: [{ color: 'FFFF0000', components: [{ ifcGuid: '2O2Fr$t4X7Zf8NOew3FNr2' }] }],
      },
    };
    const { data } = await layerReviewArtifact(reviewWithViewpoint(viewpoint));
    const project = await readBCF(data);
    const topic = [...project.topics.values()][0];
    assert.ok(topic);
    assert.equal(topic.viewpoints.length, 1);
    const decoded = topic.viewpoints[0];
    assert.equal(decoded.guid, viewpoint.guid);
    assert.deepEqual(decoded.perspectiveCamera, viewpoint.perspectiveCamera);
    assert.deepEqual(decoded.clippingPlanes, viewpoint.clippingPlanes);
    assert.deepEqual(decoded.lines, viewpoint.lines);
    assert.equal(decoded.components?.selection?.length, 1);
    assert.equal(decoded.components?.selection?.[0]?.ifcGuid, '2O2Fr$t4X7Zf8NOew3FNr2');
    assert.equal(decoded.components?.visibility?.defaultVisibility, true);
    assert.equal(decoded.components?.visibility?.exceptions?.[0]?.ifcGuid, '3O2Fr$t4X7Zf8NOew3FNr3');
    assert.equal(decoded.components?.coloring?.[0]?.color, 'FFFF0000');
  });

  it('round-trips a valid serialized orthogonal viewpoint', async () => {
    const orthogonalCamera = {
      cameraViewPoint: { x: 4, y: 5, z: 6 },
      cameraDirection: { x: 0, y: -1, z: 0 },
      cameraUpVector: { x: 0, y: 0, z: 1 },
      viewToWorldScale: 12.5,
    };
    const { data } = await layerReviewArtifact(reviewWithViewpoint({ guid: '44444444-2222-4333-8444-555555555555', orthogonalCamera }));
    const decoded = [...(await readBCF(data)).topics.values()][0]?.viewpoints[0];
    assert.ok(decoded);
    assert.equal(decoded.perspectiveCamera, undefined);
    assert.deepEqual(decoded.orthogonalCamera, orthogonalCamera);
  });

  it('round-trips a valid serialized bitmap', async () => {
    const bitmap = {
      format: 'PNG',
      reference: 'markup.png',
      location: { x: 1, y: 2, z: 3 },
      normal: { x: 0, y: 0, z: 1 },
      up: { x: 0, y: 1, z: 0 },
      height: 2.5,
    };
    const { data } = await layerReviewArtifact(reviewWithViewpoint({ guid: '55555555-2222-4333-8444-555555555555', bitmaps: [bitmap] }));
    const decoded = [...(await readBCF(data)).topics.values()][0]?.viewpoints[0];
    assert.ok(decoded);
    assert.deepEqual(decoded.bitmaps, [bitmap]);
  });

  it('treats a JSON-null optional topic viewpoint as absent', async () => {
    const base = reviewWithViewpoint({ guid: '11111111-2222-4333-8444-555555555555' });
    const serialized = JSON.stringify({
      ...base,
      topics: [{ ...base.topics![0], viewpoint: null }],
    });
    const review: RegistryReviewSummary = JSON.parse(serialized);
    const { data } = await layerReviewArtifact(review);
    const project = await readBCF(data);
    const topic = [...project.topics.values()][0];
    assert.ok(topic);
    assert.equal(topic.viewpoints.length, 0);
  });

  it('decodes JSON-serialized snapshotData byte maps and byte arrays into Uint8Array snapshots', async () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const serializedViewpoint: Record<string, unknown> = JSON.parse(JSON.stringify({
      guid: '22222222-2222-4333-8444-555555555555',
      snapshotData: pngHeader,
    }));
    const arrayViewpoint: Record<string, unknown> = {
      guid: '33333333-2222-4333-8444-555555555555',
      snapshotData: Array.from(pngHeader),
    };
    for (const viewpoint of [serializedViewpoint, arrayViewpoint]) {
      const { data } = await layerReviewArtifact(reviewWithViewpoint(viewpoint));
      const project = await readBCF(data);
      const topic = [...project.topics.values()][0];
      assert.ok(topic);
      assert.equal(topic.viewpoints.length, 1);
      assert.deepEqual(topic.viewpoints[0]?.snapshotData, pngHeader);
    }
  });

  it('rejects malformed viewpoints before BCF serialization', async () => {
    const sparseLines = Array(1);
    const badViewpoints: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['missing guid', { perspectiveCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, fieldOfView: 60 } }],
      ['non-string snapshot', { guid: '11111111-2222-4333-8444-555555555555', snapshot: 42 }],
      ['out-of-range snapshotData byte map', { guid: '11111111-2222-4333-8444-555555555555', snapshotData: { 0: 256 } }],
      ['sparse snapshotData byte map', { guid: '11111111-2222-4333-8444-555555555555', snapshotData: { 0: 1, 2: 3 } }],
      ['non-boolean defaultVisibility', { guid: '11111111-2222-4333-8444-555555555555', components: { visibility: { defaultVisibility: 'yes' } } }],
      ['sparse lines array', { guid: '11111111-2222-4333-8444-555555555555', lines: sparseLines }],
      ['invalid bitmap format', { guid: '11111111-2222-4333-8444-555555555555', bitmaps: [{ format: 'GIF', reference: 'a.gif', location: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 }, up: { x: 0, y: 1, z: 0 }, height: 1 }] }],
      ['non-plain components', { guid: '11111111-2222-4333-8444-555555555555', components: new Date() }],
      ['zero perspective fieldOfView', { guid: '11111111-2222-4333-8444-555555555555', perspectiveCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, fieldOfView: 0 } }],
      ['out-of-range perspective fieldOfView', { guid: '11111111-2222-4333-8444-555555555555', perspectiveCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, fieldOfView: 180 } }],
      ['zero perspective aspectRatio', { guid: '11111111-2222-4333-8444-555555555555', perspectiveCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, fieldOfView: 60, aspectRatio: 0 } }],
      ['zero orthogonal viewToWorldScale', { guid: '11111111-2222-4333-8444-555555555555', orthogonalCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, viewToWorldScale: 0 } }],
      ['zero orthogonal aspectRatio', { guid: '11111111-2222-4333-8444-555555555555', orthogonalCamera: { cameraViewPoint: { x: 0, y: 0, z: 0 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, viewToWorldScale: 10, aspectRatio: 0 } }],
      ['zero bitmap height', { guid: '11111111-2222-4333-8444-555555555555', bitmaps: [{ format: 'PNG', reference: 'a.png', location: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 }, up: { x: 0, y: 1, z: 0 }, height: 0 }] }],
    ];
    for (const [label, viewpoint] of badViewpoints) {
      await assert.rejects(
        layerReviewArtifact(reviewWithViewpoint(viewpoint)),
        /Invalid viewpoint in native layer review topic/,
        `expected rejection for ${label}`,
      );
    }
  });
});
