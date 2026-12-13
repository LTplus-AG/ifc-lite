/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Opening IDS-Light in Studio: the file adapter in front of `@ifc-lite/ids-authoring`. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { loadIdsStudioRuntime } from './runtime-loader';
import { importStudioFile } from './import';

const LIGHT = `ids:
  title: Doors
  ifcVersion: IFC4
  author: Teacher
  rules:
    - entity: IfcDoor
      properties:
        - name: Pset_DoorCommon.FireRating
          allowed_values: [EI30, EI60]
`;

/** ASCII text as UTF-16LE with a BOM, as Windows tools save "Unicode". */
function utf16le(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) bytes[2 + i * 2] = text.charCodeAt(i);
  return bytes;
}

describe('Studio import of IDS-Light', () => {
  it('opens IDS-Light YAML and reports its notes', async () => {
    const opened = await importStudioFile(new File([LIGHT], 'doors.yaml'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.format, 'yaml');
    assert.equal(opened.doc.ids.info.title, 'Doors');
    assert.equal(opened.doc.ids.specifications[0].requirements[0].facet.type, 'property');
    assert.deepEqual(opened.notes, ['ids.author: "Teacher" is not an e-mail address, which IDS requires; left out']);
  });

  it('opens in Studio with its import entry, which names the file', async () => {
    const opened = await importStudioFile(new File([LIGHT], 'doors.yaml'));
    assert.ok(opened.ok && opened.state, JSON.stringify(opened));
    await loadIdsStudioRuntime();
    useViewerStore.getState().idsStudioOpen(opened.state);
    try {
      assert.deepEqual(useViewerStore.getState().idsStudioState?.history.past.map((e) => e.source), [{ by: 'import', format: 'yaml', ref: 'doors.yaml' }]);
    } finally {
      useViewerStore.getState().idsStudioClose();
    }
  });

  it('refuses an IDS-Light file over 1 MB before reading it', async () => {
    const file = new File([LIGHT], 'big.yaml');
    Object.defineProperty(file, 'size', { value: 2 << 20 });
    Object.defineProperty(file, 'arrayBuffer', { value: () => assert.fail('read') });
    assert.deepEqual(await importStudioFile(file), { ok: false, error: 'input: larger than 1 MB; an import reads at most that' });
  });

  it('decodes UTF-16 YAML', async () => {
    const opened = await importStudioFile(new File([utf16le(LIGHT)], 'doors.yaml'));
    assert.ok(opened.ok, JSON.stringify(opened));
    if (!opened.ok) return;
    assert.equal(opened.doc.ids.info.title, 'Doors');
  });
});
