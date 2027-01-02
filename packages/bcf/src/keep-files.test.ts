/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Preservation of unread topic and project files across `readBCF` -> edit -> `writeBCF` (#16140).
 * Every test drives only the public `readBCF` / `writeBCF` API against ZIPs created in the test.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { readBCF, writeBCF, type BCFProject, type BCFTopic, type BCFViewpoint } from './index.js';

const TOPIC_1 = '11111111-1111-4111-8111-111111111111';
const TOPIC_2 = '22222222-2222-4222-8222-222222222222';
const VP_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMMENT_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DOC_GUID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROJ_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x09, 0x08, 0x07]);

function versionXml(version: '2.1' | '3.0'): string {
  return version === '3.0'
    ? '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="3.0"/>'
    : '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>';
}

function projectXml(version: '2.1' | '3.0', name = 'Sample'): string {
  return version === '3.0'
    ? `<?xml version="1.0" encoding="UTF-8"?><ProjectInfo><Project ProjectId="${PROJ_ID}"><Name>${name}</Name></Project></ProjectInfo>`
    : `<?xml version="1.0" encoding="UTF-8"?><ProjectExtension><Project ProjectId="${PROJ_ID}"><Name>${name}</Name></Project><ExtensionSchema/></ProjectExtension>`;
}

function cameraXml(vpGuid: string, version: '2.1' | '3.0'): string {
  const aspectRatio = version === '3.0' ? '\n    <AspectRatio>1.5</AspectRatio>' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="${vpGuid}">
  <PerspectiveCamera>
    <CameraViewPoint><X>1</X><Y>2</Y><Z>3</Z></CameraViewPoint>
    <CameraDirection><X>0</X><Y>0</Y><Z>-1</Z></CameraDirection>
    <CameraUpVector><X>0</X><Y>1</Y><Z>0</Z></CameraUpVector>
    <FieldOfView>60</FieldOfView>${aspectRatio}
  </PerspectiveCamera>
</VisualizationInfo>`;
}

async function packZip(zip: JSZip, compression: 'STORE' | 'DEFLATE' = 'DEFLATE'): Promise<Uint8Array> {
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression }));
}

async function loadSavedZip(blob: Blob): Promise<JSZip> {
  return JSZip.loadAsync(await blob.arrayBuffer());
}

function patchDeclaredUncompressedSize(zipBytes: Uint8Array, entryPath: string, fakeSize: number): void {
  const nameBytes = new TextEncoder().encode(entryPath);
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const sigs = [
    [[0x50, 0x4b, 0x03, 0x04], 22, 30],
    [[0x50, 0x4b, 0x01, 0x02], 24, 46],
  ] as const;
  for (const [sig, sizeOff, nameOff] of sigs) {
    for (let i = 0; i + nameOff + nameBytes.length <= zipBytes.length; i++) {
      if (zipBytes[i] === sig[0] && zipBytes[i + 1] === sig[1] && zipBytes[i + 2] === sig[2] && zipBytes[i + 3] === sig[3]) {
        let match = true;
        for (let j = 0; j < nameBytes.length; j++) {
          if (zipBytes[i + nameOff + j] !== nameBytes[j]) { match = false; break; }
        }
        if (match) dv.setUint32(i + sizeOff, fakeSize, true);
      }
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('keep unread BCF topic and project files (#16140)', () => {
  // Fails on main: topic attachment bytes are dropped on save.
  it('keeps an unread file in a topic folder unchanged across save', async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x00, 0xff]);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}" TopicType="Issue" TopicStatus="Open">
    <Title>Original</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
    <DocumentReference isExternal="false"><ReferencedDocument>spec.pdf</ReferencedDocument></DocumentReference>
  </Topic>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/spec.pdf`, pdfBytes, { createFolders: false });

    const project = await readBCF(await packZip(zip));
    project.topics.get(TOPIC_1)!.title = 'Edited';
    const saved = await writeBCF(project);
    const savedZip = await loadSavedZip(saved);

    expect(await savedZip.file(`${TOPIC_1}/spec.pdf`)?.async('uint8array')).toEqual(pdfBytes);
    expect((await readBCF(saved)).topics.get(TOPIC_1)?.title).toBe('Edited');
  });

  // Fails on main: project-level files (documents.bcf, documents/<guid>, extensions.xsd) are dropped on save.
  it('keeps unread project files under a wrapped archive root', async () => {
    const docsXml = `<DocumentInfo><Documents><Document Guid="${DOC_GUID}"><Filename>plan.pdf</Filename></Document></Documents></DocumentInfo>`;
    const docBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const extBytes = new TextEncoder().encode('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>');
    const zip = new JSZip();
    zip.file('Wrapped/bcf.version', versionXml('3.0'), { createFolders: false });
    zip.file('Wrapped/project.bcfp', projectXml('3.0'), { createFolders: false });
    zip.file('Wrapped/documents.bcf', docsXml, { createFolders: false });
    zip.file(`Wrapped/documents/${DOC_GUID}`, docBytes, { createFolders: false });
    zip.file('Wrapped/extensions.xsd', extBytes, { createFolders: false });
    zip.file(`Wrapped/${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}" TopicType="Issue" TopicStatus="Open">
    <Title>Project files</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
</Markup>`, { createFolders: false });

    const project = await readBCF(await packZip(zip));
    const savedZip = await loadSavedZip(await writeBCF(project));

    expect(await savedZip.file('documents.bcf')?.async('string')).toBe(docsXml);
    expect(await savedZip.file(`documents/${DOC_GUID}`)?.async('uint8array')).toEqual(docBytes);
    expect(await savedZip.file('extensions.xsd')?.async('uint8array')).toEqual(extBytes);
  });

  // Fails on main: files are lost; verifies the exact spread-copy edit pattern used by apps/viewer's bcfSlice.
  it('keeps files across viewer-style spread edits (status, comment, viewpoint, deleting another topic)', async () => {
    const docBytes = new Uint8Array([10, 20, 30, 40]);
    const snippetBytes = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;\n');
    const deletedBytes = new TextEncoder().encode('goes away with topic 2');
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('3.0'));
    zip.file('project.bcfp', projectXml('3.0'));
    zip.file('documents.bcf', '<DocumentInfo/>');
    zip.file(`documents/${DOC_GUID}`, docBytes, { createFolders: false });
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}" TopicType="Issue" TopicStatus="Open">
    <Title>Topic 1</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
    <BimSnippet SnippetType="IFC" IsExternal="false">
      <Reference>snippet.ifc</Reference>
      <ReferenceSchema>https://example.org/ifc4</ReferenceSchema>
    </BimSnippet>
  </Topic>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/snippet.ifc`, snippetBytes, { createFolders: false });
    zip.file(`${TOPIC_2}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_2}" TopicType="Issue" TopicStatus="Open">
    <Title>Topic 2</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_2}/other.pdf`, deletedBytes, { createFolders: false });

    let project: BCFProject = await readBCF(await packZip(zip));

    // 1. updateTopic (status) via spread
    const setTopic = (p: BCFProject, id: string, next: BCFTopic): BCFProject => {
      const topics = new Map(p.topics);
      topics.set(id, next);
      return { ...p, topics };
    };
    project = setTopic(project, TOPIC_1, {
      ...project.topics.get(TOPIC_1)!,
      topicStatus: 'Closed',
      modifiedDate: '2026-01-02T00:00:00Z',
    });
    // 2. addComment via spread
    const t1AfterStatus = project.topics.get(TOPIC_1)!;
    project = setTopic(project, TOPIC_1, {
      ...t1AfterStatus,
      comments: [...t1AfterStatus.comments, {
        guid: COMMENT_1,
        date: '2026-01-02T01:00:00Z',
        author: 'b@example.com',
        comment: 'Done',
      }],
    });
    // 3. addViewpoint via spread
    const t1AfterComment = project.topics.get(TOPIC_1)!;
    const newView: BCFViewpoint = {
      guid: VP_1,
      perspectiveCamera: {
        cameraViewPoint: { x: 1, y: 2, z: 3 },
        cameraDirection: { x: 0, y: 0, z: -1 },
        cameraUpVector: { x: 0, y: 1, z: 0 },
        fieldOfView: 60,
        aspectRatio: 1.5,
      },
    };
    project = setTopic(project, TOPIC_1, {
      ...t1AfterComment,
      viewpoints: [...t1AfterComment.viewpoints, newView],
    });
    // 4. deleteTopic (TOPIC_2) via spread
    const remainingTopics = new Map(project.topics);
    remainingTopics.delete(TOPIC_2);
    project = { ...project, topics: remainingTopics };

    const saved = await writeBCF(project);
    const savedZip = await loadSavedZip(saved);
    expect(await savedZip.file('documents.bcf')?.async('string')).toBe('<DocumentInfo/>');
    expect(await savedZip.file(`documents/${DOC_GUID}`)?.async('uint8array')).toEqual(docBytes);
    expect(await savedZip.file(`${TOPIC_1}/snippet.ifc`)?.async('uint8array')).toEqual(snippetBytes);
    expect(savedZip.file(`${TOPIC_2}/other.pdf`)).toBeNull();

    const reopened = await readBCF(saved);
    const t1 = reopened.topics.get(TOPIC_1)!;
    expect(t1.topicStatus).toBe('Closed');
    expect(t1.comments.map((c) => c.comment)).toEqual(['Done']);
    expect(t1.viewpoints.map((v) => v.guid)).toEqual([VP_1]);
    expect(reopened.topics.has(TOPIC_2)).toBe(false);

    // structuredClone and JSON drop kept files without throwing.
    const cloned = structuredClone(project);
    const clonedZip = await loadSavedZip(await writeBCF(cloned));
    expect(clonedZip.file(`documents/${DOC_GUID}`)).toBeNull();
    expect(clonedZip.file(`${TOPIC_1}/snippet.ifc`)).toBeNull();
    expect(JSON.parse(JSON.stringify(t1))).not.toHaveProperty('files');
  });

  // Fails on main: kept files disappear after save 1.
  it('preserves project and topic files identically across two saves', async () => {
    const projBytes = new TextEncoder().encode('project-extra');
    const topicBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file('extensions.xsd', projBytes);
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>V1</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>viewpoint.bcfv</Viewpoint><Snapshot>snapshot.png</Snapshot></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/viewpoint.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file(`${TOPIC_1}/snapshot.png`, PNG_A, { createFolders: false });
    zip.file(`${TOPIC_1}/notes.bin`, topicBytes, { createFolders: false });

    const r1 = await readBCF(await packZip(zip));
    r1.topics.get(TOPIC_1)!.title = 'V2';
    const save1 = await writeBCF(r1);

    const r2 = await readBCF(save1);
    r2.topics.get(TOPIC_1)!.title = 'V3';
    const save2 = await writeBCF(r2);

    const zip2 = await loadSavedZip(save2);
    expect(await zip2.file('extensions.xsd')?.async('uint8array')).toEqual(projBytes);
    expect(await zip2.file(`${TOPIC_1}/notes.bin`)?.async('uint8array')).toEqual(topicBytes);
    const r3 = await readBCF(save2);
    expect(r3.topics.get(TOPIC_1)?.title).toBe('V3');
    expect(r3.topics.get(TOPIC_1)?.viewpoints).toHaveLength(1);
  });

  // Fails on main: kept files are dropped; checks case-only snapshot/doc and topic-folder/project-file clash avoidance.
  it('avoids case-only collisions between generated names and kept topic or project files', async () => {
    const readmeBytes = new TextEncoder().encode('Project docs');
    const lowerBytes = new TextEncoder().encode('lower');
    const upperBytes = new TextEncoder().encode('UPPER');
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file('Documents/readme.txt', readmeBytes, { createFolders: false });
    // Topic folder name `documents` differs only by case from project folder `Documents/`.
    zip.file('documents/markup.bcf', `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="documents">
    <Title>Clash test</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>cam.bcfv</Viewpoint><Snapshot>shot.png</Snapshot></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file('documents/cam.bcfv', cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file('documents/shot.png', PNG_A, { createFolders: false });
    zip.file('documents/SNAPSHOT.PNG', PNG_B, { createFolders: false });
    zip.file('documents/doc.pdf', lowerBytes, { createFolders: false });
    zip.file('documents/DOC.PDF', upperBytes, { createFolders: false });

    const project = await readBCF(await packZip(zip));
    const saved = await writeBCF(project);
    const savedZip = await loadSavedZip(saved);

    expect(await savedZip.file('Documents/readme.txt')?.async('uint8array')).toEqual(readmeBytes);
    expect(savedZip.file('documents/markup.bcf')).toBeNull();
    expect(savedZip.file('documents-2/markup.bcf')).not.toBeNull();
    // Primary view keeps conventional `viewpoint.bcfv` (no clash), while snapshot avoids case-only clash with `SNAPSHOT.PNG`.
    expect(savedZip.file('documents-2/viewpoint.bcfv')).not.toBeNull();
    expect(savedZip.file('documents-2/snapshot.png')).toBeNull();
    expect(await savedZip.file('documents-2/SNAPSHOT.PNG')?.async('uint8array')).toEqual(PNG_B);
    expect(await savedZip.file('documents-2/doc.pdf')?.async('uint8array')).toEqual(lowerBytes);
    expect(await savedZip.file('documents-2/DOC.PDF')?.async('uint8array')).toEqual(upperBytes);

    const reopened = await readBCF(saved);
    const vp = reopened.topics.get('documents')?.viewpoints[0];
    expect(vp?.guid).toBe(VP_1);
    expect(vp?.snapshotData).toEqual(PNG_A);
  });

  // Fails on main: viewpoint.png is dropped; also ensures kept image is not inferred as a snapshot on reopen.
  it('does not turn a kept image named viewpoint.png into a snapshot for a view that has none', async () => {
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>No snapshot view</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>a.bcfv</Viewpoint></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/a.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file(`${TOPIC_1}/viewpoint.png`, PNG_B, { createFolders: false });

    const r1 = await readBCF(await packZip(zip));
    expect(r1.topics.get(TOPIC_1)?.viewpoints[0].snapshot).toBeUndefined();

    const save1 = await writeBCF(r1);
    const zip1 = await loadSavedZip(save1);
    expect(await zip1.file(`${TOPIC_1}/viewpoint.png`)?.async('uint8array')).toEqual(PNG_B);
    expect(zip1.file(`${TOPIC_1}/viewpoint.bcfv`)).toBeNull();
    expect(zip1.file(`${TOPIC_1}/snapshot.png`)).toBeNull();

    const r2 = await readBCF(save1);
    expect(r2.topics.get(TOPIC_1)?.viewpoints[0].snapshot).toBeUndefined();
    expect(r2.topics.get(TOPIC_1)?.viewpoints[0].snapshotData).toBeUndefined();

    const zip2 = await loadSavedZip(await writeBCF(r2));
    expect(await zip2.file(`${TOPIC_1}/viewpoint.png`)?.async('uint8array')).toEqual(PNG_B);
    expect(zip2.file(`${TOPIC_1}/snapshot.png`)).toBeNull();
  });

  // Guards main: a deleted view stays deleted, even if an unread snapshot.png lies beside it.
  it('does not turn an unread snapshot.png into a view after the only view was deleted', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Default image</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>a.bcfv</Viewpoint><Snapshot>shot.png</Snapshot></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/a.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file(`${TOPIC_1}/shot.png`, PNG_A, { createFolders: false });
    zip.file(`${TOPIC_1}/Snapshot.png`, PNG_B, { createFolders: false });
    zip.file(`${TOPIC_1}/spec.pdf`, new Uint8Array([7, 8, 9]), { createFolders: false });

    const project = await readBCF(await packZip(zip));
    const topic = project.topics.get(TOPIC_1)!;
    // While the view has its own image, the other image stays.
    expect(await (await loadSavedZip(await writeBCF(project))).file(`${TOPIC_1}/Snapshot.png`)?.async('uint8array')).toEqual(PNG_B);

    const edited = { ...project, topics: new Map([[TOPIC_1, { ...topic, viewpoints: [] }]]) };
    const saved = await writeBCF(edited);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/Snapshot\.png/));
    expect(await (await loadSavedZip(saved)).file(`${TOPIC_1}/spec.pdf`)?.async('uint8array')).toEqual(new Uint8Array([7, 8, 9]));
    const again = await readBCF(await writeBCF(await readBCF(saved)));
    expect(again.topics.get(TOPIC_1)?.viewpoints).toEqual([]);
  });

  // Guards main: a view whose image was cleared doesn't get another image that carries its Guid.
  it.each([`Snapshot_${VP_1}.png`, `${VP_1}_snapshot.jpg`])('does not give %s to a view whose image was cleared', async (name) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Cleared image</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>a.bcfv</Viewpoint><Snapshot>shot.png</Snapshot></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/a.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file(`${TOPIC_1}/shot.png`, PNG_A, { createFolders: false });
    zip.file(`${TOPIC_1}/${name}`, PNG_B, { createFolders: false });

    const project = await readBCF(await packZip(zip));
    const view = project.topics.get(TOPIC_1)!.viewpoints[0];
    expect(view.snapshotData).toEqual(PNG_A);
    delete view.snapshot;
    delete view.snapshotData;
    const again = await readBCF(await writeBCF(await readBCF(await writeBCF(project))));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/image of a view/));
    expect(again.topics.get(TOPIC_1)?.viewpoints.map((v) => [v.guid, v.snapshotData])).toEqual([[VP_1, undefined]]);
  });

  // Fails on main: the file is dropped. Packed without compression, so a reused buffer would show up in the bytes.
  it('keeps the original bytes when the caller reuses the input buffer', async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file('extra.bin', payload);
    const input = await packZip(zip, 'STORE');
    const project = await readBCF(input);
    input.fill(0);
    expect(await (await loadSavedZip(await writeBCF(project))).file('extra.bin')?.async('uint8array')).toEqual(payload);
  });

  // Guards main: the topic folder gets a longer name on saving, which pushes this path over the limit of the zip format.
  it('leaves out a kept file whose new path is too long for a zip file and still saves', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const longPath = `${'a/'.repeat(32_754)}bb`;
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file('t/markup.bcf', `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Long path</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
</Markup>`, { createFolders: false });
    zip.file(`t/${longPath}`, new Uint8Array([1]), { createFolders: false });

    const saved = await writeBCF(await readBCF(await packZip(zip)));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/too long/));
    expect((await readBCF(saved)).topics.get(TOPIC_1)?.title).toBe('Long path');
  });

  // Guards main at tight caps (main's result still saves and reopens within limits); fails on main when within caps.
  it('leaves out kept files that exceed entry/size limits or fail to unpack on save with a warning', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. Entry limit: exact 4 entries (no directory entries created by JSZip).
    const zipEntries = new JSZip();
    zipEntries.file('bcf.version', versionXml('2.1'));
    zipEntries.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Entry cap</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>viewpoint.bcfv</Viewpoint></Viewpoints>
</Markup>`, { createFolders: false });
    zipEntries.file(`${TOPIC_1}/viewpoint.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zipEntries.file(`${TOPIC_1}/extra.pdf`, new Uint8Array([1, 2, 3]), { createFolders: false });
    const entryArchive = await packZip(zipEntries);
    expect(Object.keys((await JSZip.loadAsync(entryArchive)).files)).toHaveLength(4);

    // Fits at 4 entries when unchanged (3 main + 1 kept = 4).
    const fitProject = await readBCF(entryArchive, { maxEntries: 4 });
    const fitSaved = await writeBCF(fitProject);
    expect(await (await loadSavedZip(fitSaved)).file(`${TOPIC_1}/extra.pdf`)?.async('uint8array')).toEqual(new Uint8Array([1, 2, 3]));
    expect((await readBCF(fitSaved, { maxEntries: 4 })).topics.size).toBe(1);

    // Adding a project name introduces project.bcfp (4 main entries), so the 5th kept entry is dropped with a warning.
    warnSpy.mockClear();
    const overflowSaved = await writeBCF({ ...fitProject, name: 'Adds project.bcfp' });
    expect(warnSpy).toHaveBeenCalled();
    expect((await loadSavedZip(overflowSaved)).file(`${TOPIC_1}/extra.pdf`)).toBeNull();
    expect((await readBCF(overflowSaved, { maxEntries: 4 })).name).toBe('Adds project.bcfp');

    // 2. Expanded-bytes limit: kept file fits initially, then dropped with warning when an edit uses the remaining budget.
    const bigPayload = new Uint8Array(3_000);
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xff;
    const zipBytes = new JSZip();
    zipBytes.file('bcf.version', versionXml('2.1'));
    zipBytes.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Size cap</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
</Markup>`, { createFolders: false });
    zipBytes.file(`${TOPIC_1}/extra.bin`, bigPayload, { createFolders: false });
    const byteArchive = await packZip(zipBytes);

    const byteProject = await readBCF(byteArchive, { maxExpandedBytes: 4_000 });
    expect(await (await loadSavedZip(await writeBCF(byteProject))).file(`${TOPIC_1}/extra.bin`)?.async('uint8array')).toEqual(bigPayload);

    warnSpy.mockClear();
    const topicsWithLongDesc = new Map(byteProject.topics);
    topicsWithLongDesc.set(TOPIC_1, { ...byteProject.topics.get(TOPIC_1)!, description: 'x'.repeat(1_500) });
    const tightSaved = await writeBCF({ ...byteProject, topics: topicsWithLongDesc });
    expect(warnSpy).toHaveBeenCalled();
    expect((await loadSavedZip(tightSaved)).file(`${TOPIC_1}/extra.bin`)).toBeNull();
    expect((await readBCF(tightSaved, { maxExpandedBytes: 4_000 })).topics.get(TOPIC_1)?.description).toHaveLength(1_500);

    // 3. Under-declared oversize attachment is NOT unpacked during readBCF; writeBCF skips it with a warning and still succeeds.
    const zipLazy = new JSZip();
    zipLazy.file('bcf.version', versionXml('2.1'));
    zipLazy.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Lazy cap</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
</Markup>`, { createFolders: false });
    zipLazy.file(`${TOPIC_1}/oversize.txt`, 'A'.repeat(20_000), { createFolders: false });
    const lazyArchive = await packZip(zipLazy, 'DEFLATE');
    patchDeclaredUncompressedSize(lazyArchive, `${TOPIC_1}/oversize.txt`, 10);

    warnSpy.mockClear();
    const lazyProject = await readBCF(lazyArchive, { maxExpandedBytes: 2_000 });
    expect(lazyProject.topics.get(TOPIC_1)?.title).toBe('Lazy cap');
    const lazySaved = await writeBCF(lazyProject);
    expect(warnSpy).toHaveBeenCalled();
    expect((await loadSavedZip(lazySaved)).file(`${TOPIC_1}/oversize.txt`)).toBeNull();
    expect((await readBCF(lazySaved, { maxExpandedBytes: 2_000 })).topics.get(TOPIC_1)?.title).toBe('Lazy cap');
  });

  // Guards main: an ordinary archive with no unread files has no symbol attached and identical output.
  it('leaves an ordinary archive without attachments unchanged and without any symbol', async () => {
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file('project.bcfp', projectXml('2.1'));
    zip.file(`${TOPIC_1}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${TOPIC_1}">
    <Title>Plain</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>a@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${VP_1}"><Viewpoint>viewpoint.bcfv</Viewpoint><Snapshot>snapshot.png</Snapshot></Viewpoints>
</Markup>`, { createFolders: false });
    zip.file(`${TOPIC_1}/viewpoint.bcfv`, cameraXml(VP_1, '2.1'), { createFolders: false });
    zip.file(`${TOPIC_1}/snapshot.png`, PNG_A, { createFolders: false });

    const project = await readBCF(await packZip(zip));
    const topic = project.topics.get(TOPIC_1)!;
    expect(Object.getOwnPropertySymbols(project)).toEqual([]);
    expect(Object.getOwnPropertySymbols(topic)).toEqual([]);

    const savedZip = await loadSavedZip(await writeBCF(project));
    expect(Object.keys(savedZip.files).sort()).toEqual([
      `${TOPIC_1}/markup.bcf`,
      `${TOPIC_1}/snapshot.png`,
      `${TOPIC_1}/viewpoint.bcfv`,
      'bcf.version',
      'project.bcfp',
    ]);
  });
});
