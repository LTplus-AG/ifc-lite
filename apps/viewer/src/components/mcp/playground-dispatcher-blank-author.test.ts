/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The playground's BCF tools refuse a blank author ('' or whitespace) with
 * INVALID_INPUT, the same contract as the MCP server's input schema.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { ToolErrorCode } from '@ifc-lite/mcp/browser';
import { dispatch, parsePlaygroundModel } from './playground-dispatcher.js';

const IFC = ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', "#1= IFCPROJECT('0Proj000000000000000001',$,'Proj',$,$,$,$,$,$);",
  'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');

for (const author of ['', '   ']) {
  it(`playground BCF tools refuse author ${JSON.stringify(author)}`, async () => {
    const model = await parsePlaygroundModel(new TextEncoder().encode(IFC).buffer as ArrayBuffer, 'fixture.ifc');
    const created = await dispatch(model, 'bcf_topic_create', { title: 'Clash', author });
    assert.equal(created.errorCode, ToolErrorCode.INVALID_INPUT, created.text);
    const named = await dispatch(model, 'bcf_topic_create', { title: 'Clash' });
    const guid = (named.structured as { guid: string }).guid;
    for (const [tool, args] of [['bcf_topic_update', { guid, modified_by: author, comment: 'x' }], ['bcf_topic_close', { guid, modified_by: author }]] as const) {
      const refused = await dispatch(model, tool, args);
      assert.equal(refused.errorCode, ToolErrorCode.INVALID_INPUT, refused.text);
    }
  });
}
