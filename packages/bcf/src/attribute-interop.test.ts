/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readBCF } from './index.js';

describe.each(['2.1', '3.0'])('BCF %s', version => {
  const v3 = version === '3.0';
  const topic = 'b1234567-1234-4567-89ab-0123456789ab';
  const view = 'a1234567-1234-4567-89ab-0123456789ab';
  it.each([
    ['plain', 'a', 'a'],
    ['decimal', '&#97;', '&#97;'],
    ['hex', '&#x61;', '&#x61;'],
    ['mixed', '&#97;', '&#x61;'],
  ])('reads quoted attributes and keeps snapshot links with %s GUIDs', async (_, markup, camera) => {
    const tag = v3 ? 'ViewPoint' : 'Viewpoints';
    const ref = `<${tag} Guid="${markup}${view.slice(1)}"><Viewpoint>camera.bcfv</Viewpoint><Snapshot>vendor.png</Snapshot></${tag}>`;
    const zip = new JSZip();
    zip.file('bcf.version', `<Version VersionId="${version}"/>`);
    zip.file(`${topic}/markup.bcf`, `<Markup>
      <Topic TopicStatus='Guid="wrong" > 0' Guid="${topic}" TopicType = 'A&#38;B'>
        <Title>Door</Title><CreationDate>2026-01-01T00:00:00Z</CreationDate><CreationAuthor>a@example.org</CreationAuthor>
        <BimSnippet SnippetType = 'A > B &amp;quot;' ${v3 ? 'IsExternal' : 'isExternal'}="&#49;">
          <Reference>https://example.org/a</Reference><ReferenceSchema>https://example.org/schema</ReferenceSchema>
        </BimSnippet>
        ${v3 ? `<Viewpoints>${ref}</Viewpoints>` : ''}
      </Topic>${v3 ? '' : ref}
    </Markup>`);
    zip.file(`${topic}/camera.bcfv`, `<VisualizationInfo Guid="${camera}${view.slice(1)}"></VisualizationInfo>`);
    zip.file(`${topic}/vendor.png`, new Uint8Array([1, 2, 3]));

    const project = await readBCF(await zip.generateAsync({ type: 'uint8array' }));
    const result = project.topics.get(topic);
    expect(result).toMatchObject({
      topicType: 'A&B',
      topicStatus: 'Guid="wrong" > 0',
      bimSnippet: { snippetType: 'A > B &quot;', isExternal: true },
    });
    expect(result?.viewpoints[0]?.guid).toBe(view);
    expect(result?.viewpoints[0]?.snapshotData).toEqual(new Uint8Array([1, 2, 3]));
  });
});
