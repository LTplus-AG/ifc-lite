/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { getViewerHtml } from './viewer-html.js';

describe('getViewerHtml', () => {
  it('escapes HTML characters in model names and composes all inline script sections', () => {
    const html = getViewerHtml('<script>"test" & \'model\'</script>');
    expect(html).toContain('&lt;script&gt;&quot;test&quot; &amp; &#39;model&#39;&lt;/script&gt;');
    expect(html).not.toContain('<script>"test"');
    expect(html).toContain('const mat4 = {');
    expect(html).toContain('function addMeshBatch(meshes)');
    expect(html).toContain('function ensurePickFbo()');
    expect(html).toContain('function handleCommand(cmd)');
    expect(html).toContain('async function parseMeshesViaPrePass(api, content, opts)');
    expect(html).toContain('requestAnimationFrame(render);');
  });
});
