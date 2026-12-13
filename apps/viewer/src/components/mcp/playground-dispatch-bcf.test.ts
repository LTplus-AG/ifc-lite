/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readBCF } from '@ifc-lite/bcf';
import { dispatch, parsePlaygroundModel } from './playground-dispatcher.js';
import { playgroundFiles } from './playground-files.js';

it('#7955 W2-02 stages the originating system on BCF viewpoint selections', async (t) => {
  t.after(() => playgroundFiles.clear());
  const ifcGuid = '0aBcDeFgHiJkLmNoPqRsT1';
  const step = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;',
    'DATA;', `#1=IFCWALL('${ifcGuid}',$,'Wall',$,$,$,$,$,.STANDARD.);`, 'ENDSEC;',
    'END-ISO-10303-21;', '',
  ].join('\n');
  const model = await parsePlaygroundModel(new TextEncoder().encode(step).buffer, 'wall.ifc');
  const created = await dispatch(model, 'bcf_topic_create', { title: 'Selected wall' });
  assert.equal(created.isError, false, created.text);
  const { guid } = created.structured as { guid: string };

  const result = await dispatch(model, 'bcf_viewpoint_create', { guid, selection_global_ids: [ifcGuid] });
  assert.equal(result.isError, false, result.text);
  assert.ok(result.download);
  const staged = playgroundFiles.list().find((file) => file.id === result.download?.fileId);
  assert.ok(staged);
  const archive = await readBCF(await staged.blob.arrayBuffer());
  const selection = archive.topics.get(guid)?.viewpoints[0]?.components?.selection;
  assert.equal(selection?.[0]?.ifcGuid, ifcGuid);
  assert.equal(selection[0].originatingSystem, 'ifc-lite-playground');
});
