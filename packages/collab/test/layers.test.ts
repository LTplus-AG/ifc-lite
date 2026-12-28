/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Layer extraction: a per-user IFCX layer round-tripped through the
 * filter must contain only that user's contribution.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCollabDoc } from '../src/doc/schema.js';
import { createEntity, setAttribute } from '../src/doc/entity.js';
import { captureBaseline, extractUserLayer } from '../src/snapshot/layers.js';

describe('extractUserLayer', () => {
  it('captures one peer\'s edits since baseline', () => {
    const doc = createCollabDoc();
    createEntity(doc, 'wall');
    setAttribute(doc, 'wall', 'Name', 'baseline');
    const baseline = captureBaseline(doc);

    setAttribute(doc, 'wall', 'Name', 'after');
    setAttribute(doc, 'wall', 'Description', 'extra');

    const layer = extractUserLayer(doc, baseline, { clientId: doc.clientID });
    // Layer must contain at least the wall and its post-baseline updates.
    expect(layer.data.find((n) => n.path === 'wall')).toBeTruthy();
    const wallNode = layer.data.find((n) => n.path === 'wall')!;
    expect(wallNode.attributes?.Name).toBe('after');
    expect(wallNode.attributes?.Description).toBe('extra');
  });

  it('excludes a second peer\'s edits — the single-client fixture above cannot observe this', () => {
    // With only one clientID ever touching `doc`, the test above passes
    // whether or not extraction actually filters anything —
    // "everything belongs to the only client" is true either way. This
    // fixture needs two distinct clientIDs to discriminate "filtered
    // correctly" from "filtering is a no-op".
    const doc = createCollabDoc();
    createEntity(doc, 'wall');
    setAttribute(doc, 'wall', 'Name', 'from-peer-A');
    const clientA = doc.clientID;

    const peerDoc = createCollabDoc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    peerDoc.clientID = clientA + 1; // distinct from doc's clientID
    setAttribute(peerDoc, 'wall', 'Description', 'from-peer-B');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(doc)));

    const layer = extractUserLayer(doc, undefined, { clientId: clientA });
    const wallNode = layer.data.find((n) => n.path === 'wall');
    expect(wallNode?.attributes?.Name).toBe('from-peer-A');
    expect(wallNode?.attributes?.Description).toBeUndefined();
  });

  it('keeps peer writes under another client’s maps without copying the owner’s values', () => {
    const owner = createCollabDoc();
    createEntity(owner, 'wall', { attributes: { Name: 'Owner', Description: 'Before' } });
    createEntity(owner, 'untouched');
    const peer = createCollabDoc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(owner));
    const baseline = captureBaseline(peer);
    setAttribute(peer, 'wall', 'Description', 'After');
    setAttribute(peer, 'wall', 'ObjectType', 'Partition');
    createEntity(peer, 'door');
    Y.applyUpdate(owner, Y.encodeStateAsUpdate(peer, baseline));

    for (const doc of [peer, owner]) {
      const before = Y.encodeStateAsUpdate(doc);
      const layer = extractUserLayer(doc, baseline, { clientId: peer.clientID });
      expect(layer.data.map(node => node.path).sort()).toEqual(['door', 'wall']);
      expect(layer.data.find(node => node.path === 'wall')?.attributes).toEqual({
        Description: 'After', ObjectType: 'Partition',
      });
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    }
  });

  it('puts an element someone added under the storey of someone else (#14791)', () => {
    const to = (path: string) => ({ 'ifc-lite::entityPath': path });
    const owner = createCollabDoc(), create = (doc: Y.Doc, path: string, code: string, props: Record<string, unknown> = {}) =>
      createEntity(doc, path, { attributes: { 'bsi::ifc::class': { code }, ...Object.fromEntries(Object.entries(props).map(([key, value]) => [`bsi::ifc::prop::${key}`, value])) } });
    create(owner, 'storey', 'IfcBuildingStorey');
    create(owner, 'other', 'IfcWall');
    create(owner, 'otherRelation', 'IfcRelContainedInSpatialStructure', { RelatingStructure: to('storey'), RelatedElements: [to('other')] });
    const peer = createCollabDoc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(owner));
    create(peer, 'terminal', 'IfcAirTerminal');
    create(peer, 'port', 'IfcDistributionPort');
    create(peer, 'relation', 'IfcRelContainedInSpatialStructure', { RelatingStructure: to('storey'), RelatedElements: [to('terminal')] });
    create(peer, 'nesting', 'IfcRelNests', { RelatingObject: to('terminal'), RelatedObjects: [to('port')] });
    // Sorted: which client's child comes first depends on their random numbers.
    const held = (clientId?: number) => Object.fromEntries(extractUserLayer(peer, undefined, { clientId }).data
      .flatMap(({ path, children }) => children ? [[path, Object.values(children).sort()]] : []));
    expect(held(peer.clientID)).toEqual({ storey: ['terminal'], terminal: ['port'] });
    expect(held(owner.clientID)).toEqual({ storey: ['other'] });
    expect(held()).toEqual({ storey: ['other', 'terminal'], terminal: ['port'] });
  });
});
