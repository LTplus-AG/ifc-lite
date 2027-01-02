/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFCLITE_ATTR, type IfcxNode } from '@ifc-lite/ifcx';
import { expect, it } from 'vitest';
import { diffSnapshots } from '../src/branch/diff-snapshots.js';
import { createEntity, removeChild, setChild } from '../src/doc/entity.js';
import { createCollabDoc } from '../src/doc/schema.js';
import { snapshotToIfcx } from '../src/snapshot/to-ifcx.js';

// #13918. Repeated paths include historical opinions even when the last
// child is the same, and only a final defined true hides the whole path.
it('diffs a large snapshot with split nodes and interleaved deletion opinions', () => {
  const doc = createCollabDoc();
  const empty = snapshotToIfcx(doc);
  doc.destroy();
  const shared = Array.from({ length: 4096 }, (_, i) => ({
    path: 'wall-' + i, attributes: { Name: 'Wall ' + i },
  }));
  const opinion = (path: string, value: unknown): IfcxNode => ({
    path, attributes: { [IFCLITE_ATTR.DELETED]: value },
  });
  const from = { ...empty, data: [
    ...shared, { path: 'z' }, { path: 'a' }, opinion('back', true),
    { path: 'history', children: { old: 'a' } }, { path: 'history', children: { old: null } },
    { path: 'order', attributes: { b: 1, a: 2 } },
  ] };
  const to = { ...empty, data: [
    opinion('z', true), ...shared, opinion('z', undefined), { path: 'z' },
    opinion('back', true), opinion('back', false),
    opinion('again', true), opinion('again', null),
    { path: 'history', children: { old: 'b' } }, { path: 'history', children: { old: null } },
    { path: 'order', attributes: { a: 2, b: 1 } },
  ] };
  expect(diffSnapshots(from, to)).toEqual({
    added: ['again', 'back'], removed: ['a', 'z'], changed: ['history', 'order'],
  });
});

it('preserves edge histories, insertion and sorted order, and omitted null attributes', () => {
  const doc = createCollabDoc();
  try {
    createEntity(doc, 'holder', { stampCreatedAt: false, attributes: { Name: 'H', unset: null } });
    doc.transact(() => {
      setChild(doc, 'holder', 'stable', 's');
      for (const child of ['z', 'a', 'y']) setChild(doc, 'holder', 'edge', child);
      removeChild(doc, 'holder', 'edge');
      setChild(doc, 'holder', 'edge', 'b');
      removeChild(doc, 'holder', 'edge');
      setChild(doc, 'holder', 'edge', 'current');
      removeChild(doc, 'holder', 'gone');
    });
    const { data } = snapshotToIfcx(doc);
    expect(data[0].attributes).toEqual({ Name: 'H' });
    expect(data.map(node => node.children)).toEqual([
      { stable: 's', edge: 'a', gone: null }, { edge: 'z' },
      { edge: 'b' }, { edge: null }, { edge: 'y' }, { edge: null }, { edge: 'current' },
    ]);
    expect(Object.keys(data[0].children ?? {})).toEqual(['stable', 'edge', 'gone']);
    const sorted = snapshotToIfcx(doc, { sortChildren: true });
    expect(Object.keys(sorted.data[0].children ?? {})).toEqual(['edge', 'gone', 'stable']);
    expect(sorted.data).toEqual(data);
  } finally {
    doc.destroy();
  }
});
