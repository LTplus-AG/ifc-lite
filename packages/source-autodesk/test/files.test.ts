/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it } from 'vitest';
import { listFiles } from '../src/files.js';
import { address, type Address } from '../src/refs.js';

it('reads included versions at most once per page and keeps the first matching row (#15259)', async () => {
  const project: Address = { kind: 'project', project: 'project', region: 'EMEA' };
  const folder = address({ ...project, kind: 'folder', id: 'folder' });
  const data = Array.from({ length: 40 }, (_, i) => ({
    type: 'items', id: `item-${i}`, attributes: { displayName: `item-${i}.ifc` },
    relationships: { tip: { data: { id: `tip-${i}` } } },
  }));
  let rowVisits = 0;
  const row = (type: string, id: string, displayName: string) => ({
    get type() { rowVisits++; return type; },
    id,
    attributes: { displayName },
  });
  const included = [
    row('items', 'tip-0', 'other-type.ifc'),
    row('versions', 'tip-0', 'first.ifc'),
    ...data.slice(1, -1).map((_, i) => row('versions', `tip-${i + 1}`, `version-${i + 1}.ifc`)).reverse(),
    row('versions', 'tip-0', 'duplicate.ifc'),
  ];
  const cursor = '/data/v1/projects/project/folders/folder/contents?page[number]=2';
  const result = await listFiles({
    get: async () => ({ data, included, links: { next: cursor } }),
    storage: async () => { throw new Error('Unexpected storage request'); },
  }, project, folder);

  expect(result.cursor).toContain('page[number]=2');
  expect(result.items.map((file) => file.name)).toEqual([
    'first.ifc', ...data.slice(1, -1).map((_, i) => `version-${i + 1}.ifc`), 'item-39.ifc',
  ]);
  expect(rowVisits).toBeLessThanOrEqual(included.length);
});
