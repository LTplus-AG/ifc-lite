/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getViewerHtml } from '../src/viewer-html.js';

describe('getViewerHtml', () => {
  it('escapes HTML characters in model names and composes all inline script sections', () => {
    const html = getViewerHtml('<script>"test" & \'model\'</script>');
    assert.ok(html.includes('&lt;script&gt;&quot;test&quot; &amp; &#39;model&#39;&lt;/script&gt;'));
    assert.ok(!html.includes('<script>"test"'));
    assert.ok(html.includes('const mat4 = {'));
    assert.ok(html.includes('function addMeshBatch(meshes)'));
    assert.ok(html.includes('function ensurePickFbo()'));
    assert.ok(html.includes('function handleCommand(cmd)'));
    assert.ok(html.includes('async function parseMeshesViaPrePass(api, content, opts)'));
    assert.ok(html.includes('requestAnimationFrame(render);'));
  });
});
