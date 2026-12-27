/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14568: text that looks like a STEP token (`#12`) is held in the document as `{ literal: '#12' }` so that a STEP
 * writer quotes it. That marker means nothing in IFCX, whose reader takes a Name only as plain text, so no file
 * written from the document may carry it. The document itself keeps it.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { forkSession, mergeBranch } from '../src/branch/branch.js';
import { createEntity, entityToJSON, getAttribute, getEntity, setAttribute } from '../src/doc/entity.js';
import { createCollabDoc } from '../src/doc/schema.js';
import { createCollabSession } from '../src/session.js';
import { applyIfcxOverlay, seedFromIfcx } from '../src/snapshot/from-ifcx.js';
import { extractUserLayer } from '../src/snapshot/layers.js';
import { extractMinimalLayer } from '../src/snapshot/minimal-layer.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';

const NAME = 'bsi::ifc::prop::Name';
const TAG = 'bsi::ifc::prop::Tag';
const WALL = '/m0/0wall';

function roomWithWall() {
  const doc = createCollabDoc();
  createEntity(doc, '/m0/0before', { ifcClass: 'IfcWall' });
  const baseline = Y.encodeStateAsUpdate(doc);
  createEntity(doc, WALL, { ifcClass: 'IfcWall', attributes: { [NAME]: { literal: '#12' }, [TAG]: { literal: '.A.' } } });
  return { doc, baseline };
}
const attributesOf = (file: ReturnType<typeof snapshotToIfcx>, path = WALL) => file.data.find((node) => node.path === path)?.attributes;

describe('text held as { literal } in a room document (#14568)', () => {
  it('is plain text in a snapshot, and the document keeps the marker', () => {
    const { doc } = roomWithWall();
    expect(attributesOf(snapshotToIfcx(doc))).toMatchObject({ [NAME]: '#12', [TAG]: '.A.' });
    expect(entityToJSON(getEntity(doc, WALL)!).attributes[NAME]).toEqual({ literal: '#12' });
  });

  it('is plain text in a user layer and in a minimal layer', () => {
    const { doc, baseline } = roomWithWall();
    expect(attributesOf(extractUserLayer(doc, undefined, { clientId: doc.clientID }))).toMatchObject({ [NAME]: '#12', [TAG]: '.A.' });
    expect(attributesOf(extractMinimalLayer(doc, baseline))).toMatchObject({ [NAME]: '#12', [TAG]: '.A.' });
  });

  it('stays the same as plain text through snapshot, seed and snapshot (files carry no STEP marker)', () => {
    const { doc } = roomWithWall();
    const first = snapshotToIfcx(doc, { timestamp: 'T' });
    const again = createCollabDoc();
    seedFromIfcx(again, first);
    expect(getAttribute(again, WALL, NAME)).toBe('#12');
    expect(snapshotToIfcx(again, { timestamp: 'T' })).toEqual(first);
  });

  it('keeps { literal } in the parent document after a branch merge with strategy "layer"', async () => {
    const parent = await createCollabSession({
      roomId: 'parent-literal-layer',
      user: { id: 'u1', name: 'Owner' },
      provider: 'memory',
    });
    parent.transact(() => {
      createEntity(parent.doc, '/m0/0existing', { ifcClass: 'IfcWall', attributes: { [NAME]: 'Wall 1' } });
    });
    const branch = await forkSession(parent, { name: 'literal-edits' });
    branch.session.transact(() => {
      createEntity(branch.session.doc, WALL, {
        ifcClass: 'IfcWall',
        attributes: { [NAME]: { literal: '#12' }, [TAG]: { literal: '.A.' } },
      });
      setAttribute(branch.session.doc, '/m0/0existing', NAME, { literal: '#34' });
    });

    mergeBranch(parent, branch, 'layer');

    expect(getAttribute(parent.doc, WALL, NAME)).toEqual({ literal: '#12' });
    expect(getAttribute(parent.doc, WALL, TAG)).toEqual({ literal: '.A.' });
    expect(getAttribute(parent.doc, '/m0/0existing', NAME)).toEqual({ literal: '#34' });
    expect(attributesOf(snapshotToIfcx(parent.doc), WALL)).toMatchObject({ [NAME]: '#12', [TAG]: '.A.' });

    branch.session.dispose();
    parent.dispose();
  });

  it('stays held in a document that a layer with the same text is applied to, and follows a new text', () => {
    const { doc } = roomWithWall();
    const layer = snapshotToIfcx(doc);
    applyIfcxOverlay(doc, layer);
    expect(getAttribute(doc, WALL, NAME)).toEqual({ literal: '#12' });
    layer.data.find((node) => node.path === WALL)!.attributes![NAME] = 'Wall';
    applyIfcxOverlay(doc, layer);
    expect(getAttribute(doc, WALL, NAME)).toBe('Wall');
  });

  it('clears a stale legacy plain-key edit while retaining { literal } on overlay apply', () => {
    const { doc } = roomWithWall();
    const layer = snapshotToIfcx(doc);
    // Simulate an older client leaving plain 'Name' / 'Tag' beside canonical bsi::ifc::prop::*.
    setAttribute(doc, WALL, 'Name', 'Renamed');
    setAttribute(doc, WALL, 'Tag', 'OldTag');
    applyIfcxOverlay(doc, layer);
    expect(getAttribute(doc, WALL, NAME)).toEqual({ literal: '#12' });
    expect(getAttribute(doc, WALL, TAG)).toEqual({ literal: '.A.' });
    expect(getAttribute(doc, WALL, 'Name')).toBeUndefined();
    expect(getAttribute(doc, WALL, 'Tag')).toBeUndefined();
    expect(attributesOf(snapshotToIfcx(doc))).toMatchObject({ [NAME]: '#12', [TAG]: '.A.' });
  });

  it('leaves every other value alone', () => {
    const doc = createCollabDoc();
    createEntity(doc, WALL, { ifcClass: 'IfcWall' });
    const kept: Record<string, unknown> = {
      'bsi::ifc::prop::Coordinates': [1, 2],
      'bsi::ifc::prop::Value': { typed: { type: 'IfcLabel', value: '#12' } },
      'bsi::ifc::prop::Extra': { literal: '#12', unit: 'm' },
      'bsi::ifc::prop::Number': { literal: 12 },
      'vendor::Name': { literal: '#12' },
    };
    for (const [key, value] of Object.entries(kept)) setAttribute(doc, WALL, key, value);
    expect(attributesOf(snapshotToIfcx(doc))).toMatchObject(kept);
  });
});
