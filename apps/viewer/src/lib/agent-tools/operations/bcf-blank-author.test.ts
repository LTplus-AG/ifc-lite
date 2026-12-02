/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `bcf.author` refuses a blank author ('' or whitespace) and keeps the previous one. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ToolErrorCode } from '@ifc-lite/mcp/browser';
import { useViewerStore } from '@/store';
import { viewerHost } from '@/test/agent-tools-fixture';
import { dispatchMainViewerTool } from '../main-viewer-dispatch';

const setAuthor = (value: string) => dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', {
  operation_id: 'bcf.author', input: { value },
}, { canEdit: () => true });

for (const value of ['', '   ', '\t\n']) {
  it(`bcf.author refuses ${JSON.stringify(value)} and keeps the previous author`, async () => {
    useViewerStore.getState().setBcfAuthor('alice@example.com');
    const result = await setAuthor(value);
    assert.equal(result.errorCode, ToolErrorCode.INVALID_INPUT, result.text);
    assert.equal(useViewerStore.getState().bcfAuthor, 'alice@example.com');
  });
}

it('bcf.author still accepts a named author', async () => {
  const result = await setAuthor('bob@example.com');
  assert.equal(result.errorCode, undefined, result.text);
  assert.equal(useViewerStore.getState().bcfAuthor, 'bob@example.com');
});
