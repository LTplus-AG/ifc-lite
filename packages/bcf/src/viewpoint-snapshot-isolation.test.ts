/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { readBCF } from './reader.js';
import { writeBCF } from './writer.js';
import type { BCFProject, BCFViewpoint } from './types.js';

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x09, 0x08]);
const JPG_C = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const CAMERA = {
  cameraViewPoint: { x: 1, y: 2, z: 3 },
  cameraDirection: { x: 0, y: 0, z: -1 },
  cameraUpVector: { x: 0, y: 1, z: 0 },
  fieldOfView: 60,
  aspectRatio: 1.5,
};

function visInfoXml(guid: string, version: '2.1' | '3.0' = '2.1'): string {
  const aspectRatio = version === '3.0' ? '\n    <AspectRatio>1.5</AspectRatio>' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="${guid}">
  <PerspectiveCamera>
    <CameraViewPoint><X>1</X><Y>2</Y><Z>3</Z></CameraViewPoint>
    <CameraDirection><X>0</X><Y>0</Y><Z>-1</Z></CameraDirection>
    <CameraUpVector><X>0</X><Y>1</Y><Z>0</Z></CameraUpVector>
    <FieldOfView>60</FieldOfView>${aspectRatio}
  </PerspectiveCamera>
</VisualizationInfo>`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BCF viewpoint snapshot isolation and snapshot-only entries (#15599)', () => {
  for (const version of ['2.1', '3.0'] as const) {
    it(`does not attach viewpoint A's snapshot.png to snapshot-less viewpoint B across write/read/re-export (${version})`, async () => {
      const topicGuid = '11111111-1111-4111-8111-111111111111';
      const vpA: BCFViewpoint = {
        guid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        perspectiveCamera: CAMERA,
        snapshotData: PNG_A,
      };
      const vpB: BCFViewpoint = {
        guid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        perspectiveCamera: CAMERA,
      };
      const project: BCFProject = {
        version,
        name: 'Snapshot isolation',
        topics: new Map([[topicGuid, {
          guid: topicGuid,
          title: 'Two viewpoints',
          topicType: 'Issue',
          topicStatus: 'Open',
          creationDate: '2026-01-01T00:00:00Z',
          creationAuthor: 'test@example.com',
          comments: [],
          viewpoints: [vpA, vpB],
        }]]),
      };

      const exported = await writeBCF(project);
      const imported = await readBCF(exported);
      const topic = imported.topics.get(topicGuid);
      expect(topic?.viewpoints).toHaveLength(2);

      const importedA = topic?.viewpoints.find((vp) => vp.guid === vpA.guid);
      const importedB = topic?.viewpoints.find((vp) => vp.guid === vpB.guid);
      expect(importedA?.snapshotData).toEqual(PNG_A);
      expect(importedA?.snapshot).toMatch(/^data:image\/png;base64,/);
      expect(importedB?.snapshot).toBeUndefined();
      expect(importedB?.snapshotData).toBeUndefined();

      // Re-exporting must not synthesize a snapshot file for viewpoint B.
      const reExported = await writeBCF(imported);
      const zip = await JSZip.loadAsync(await reExported.arrayBuffer());
      expect(zip.file(`${topicGuid}/snapshot.png`)).not.toBeNull();
      expect(zip.file(`${topicGuid}/${vpB.guid}_snapshot.png`)).toBeNull();
    });
  }

  it('preserves snapshot-only viewpoint entries in BCF 2.1 and round-trips through writeBCF -> readBCF', async () => {
    const topicGuid = '22222222-2222-4222-8222-222222222222';
    const vpA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const vpSnapOnly = 'cccccccc-1111-4111-8111-111111111111';

    const zip = new JSZip();
    zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>');
    zip.file(`${topicGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topicGuid}">
    <Title>Snapshot-only 2.1</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>test@example.com</CreationAuthor>
  </Topic>
  <Viewpoints Guid="${vpA}">
    <Viewpoint>viewpoint.bcfv</Viewpoint>
    <Snapshot>snapshot.png</Snapshot>
  </Viewpoints>
  <Viewpoints Guid="${vpSnapOnly}">
    <Snapshot>detail.jpg</Snapshot>
  </Viewpoints>
</Markup>`);
    zip.file(`${topicGuid}/viewpoint.bcfv`, visInfoXml(vpA, '2.1'));
    zip.file(`${topicGuid}/snapshot.png`, PNG_A);
    zip.file(`${topicGuid}/detail.jpg`, JPG_C);

    const project = await readBCF(await zip.generateAsync({ type: 'nodebuffer' }));
    const viewpoints = project.topics.get(topicGuid)?.viewpoints ?? [];
    expect(viewpoints.map((vp) => vp.guid)).toEqual([vpA, vpSnapOnly]);
    expect(viewpoints[0].snapshotData).toEqual(PNG_A);
    expect(viewpoints[1].snapshotData).toEqual(JPG_C);
    expect(viewpoints[1].snapshot).toMatch(/^data:image\/jpeg;base64,/);
    expect(viewpoints[1].perspectiveCamera).toBeUndefined();

    // Round-trip write -> read preserves `.bcfv` in BCF 2.1 and keeps the snapshot intact.
    const reExported = await writeBCF(project);
    const outZip = await JSZip.loadAsync(await reExported.arrayBuffer());
    expect(outZip.file(`${topicGuid}/${vpSnapOnly}_viewpoint.bcfv`)).not.toBeNull();
    const roundTripped = await readBCF(reExported);
    const rtViewpoints = roundTripped.topics.get(topicGuid)?.viewpoints ?? [];
    expect(rtViewpoints.map((vp) => vp.guid)).toEqual([vpA, vpSnapOnly]);
    expect(rtViewpoints[1].snapshotData).toEqual(JPG_C);
  });

  it('preserves and round-trips snapshot-only entries in BCF 3.0 without failing camera validation', async () => {
    const topicGuid = '33333333-3333-4333-8333-333333333333';
    const vpNoSnap = 'dddddddd-1111-4111-8111-111111111111';
    const vpSnapOnly = 'eeeeeeee-1111-4111-8111-111111111111';

    const zip = new JSZip();
    zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="3.0"/>');
    zip.file(`${topicGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topicGuid}" TopicType="Issue" TopicStatus="Open">
    <Title>Snapshot-only 3.0</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>test@example.com</CreationAuthor>
    <Viewpoints>
      <ViewPoint Guid="${vpNoSnap}">
        <Viewpoint>viewpoint.bcfv</Viewpoint>
      </ViewPoint>
      <ViewPoint Guid="${vpSnapOnly}">
        <Snapshot>snapshot.png</Snapshot>
      </ViewPoint>
    </Viewpoints>
  </Topic>
</Markup>`);
    zip.file(`${topicGuid}/viewpoint.bcfv`, visInfoXml(vpNoSnap, '3.0'));
    zip.file(`${topicGuid}/snapshot.png`, PNG_B);

    const imported = await readBCF(await zip.generateAsync({ type: 'nodebuffer' }));
    const viewpoints = imported.topics.get(topicGuid)?.viewpoints ?? [];
    expect(viewpoints.map((vp) => vp.guid)).toEqual([vpNoSnap, vpSnapOnly]);
    expect(viewpoints[0].snapshot).toBeUndefined();
    expect(viewpoints[0].snapshotData).toBeUndefined();
    expect(viewpoints[1].snapshotData).toEqual(PNG_B);
    expect(viewpoints[1].snapshot).toMatch(/^data:image\/png;base64,/);

    // BCF 3.0 read -> write -> read must succeed (omitting <Viewpoint> and .bcfv for snapshot-only).
    const reExported = await writeBCF(imported);
    const outZip = await JSZip.loadAsync(await reExported.arrayBuffer());
    expect(outZip.file(`${topicGuid}/viewpoint.bcfv`)).not.toBeNull();
    expect(outZip.file(`${topicGuid}/${vpSnapOnly}_viewpoint.bcfv`)).toBeNull();
    const outMarkup = await outZip.file(`${topicGuid}/markup.bcf`)!.async('string');
    const snapOnlyBlock = outMarkup.match(new RegExp(`<ViewPoint Guid="${vpSnapOnly}">([\\s\\S]*?)</ViewPoint>`));
    expect(snapOnlyBlock?.[1]).not.toContain('<Viewpoint>');
    expect(snapOnlyBlock?.[1]).toContain('<Snapshot>');

    const roundTripped = await readBCF(reExported);
    const rtViewpoints = roundTripped.topics.get(topicGuid)?.viewpoints ?? [];
    expect(rtViewpoints.map((vp) => vp.guid)).toEqual([vpNoSnap, vpSnapOnly]);
    expect(rtViewpoints[0].snapshot).toBeUndefined();
    expect(rtViewpoints[0].perspectiveCamera?.aspectRatio).toBe(1.5);
    expect(rtViewpoints[1].snapshotData).toEqual(PNG_B);
    expect(rtViewpoints[1].perspectiveCamera).toBeUndefined();
  });

  it('matches an unused .bcfv by GUID when markup omits or misnames <Viewpoint>, avoiding duplicate-GUID splits', async () => {
    const topicGuid = '44444444-4444-4444-8444-444444444444';
    const vpOmitted = '11111111-2222-4333-8444-555555555555';
    const vpMissingName = '22222222-3333-4444-8555-666666666666';

    const zip = new JSZip();
    zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>');
    zip.file(`${topicGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topicGuid}">
    <Title>GUID reconciliation</Title>
  </Topic>
  <Viewpoints Guid="${vpOmitted}">
    <Snapshot>photo_a.png</Snapshot>
  </Viewpoints>
  <Viewpoints Guid="${vpMissingName}">
    <Viewpoint>stale_name.bcfv</Viewpoint>
    <Snapshot>photo_b.png</Snapshot>
  </Viewpoints>
</Markup>`);
    zip.file(`${topicGuid}/${vpOmitted}.bcfv`, visInfoXml(vpOmitted, '2.1'));
    zip.file(`${topicGuid}/${vpMissingName}.bcfv`, visInfoXml(vpMissingName, '2.1'));
    zip.file(`${topicGuid}/photo_a.png`, PNG_A);
    zip.file(`${topicGuid}/photo_b.png`, PNG_B);

    const warnings: string[] = [];
    const project = await readBCF(await zip.generateAsync({ type: 'nodebuffer' }), {
      onWarning: (msg) => warnings.push(msg),
    });
    const viewpoints = project.topics.get(topicGuid)?.viewpoints ?? [];
    expect(viewpoints).toHaveLength(2);
    expect(viewpoints.map((vp) => vp.guid)).toEqual([vpOmitted, vpMissingName]);
    expect(viewpoints[0].perspectiveCamera).toBeDefined();
    expect(viewpoints[0].snapshotData).toEqual(PNG_A);
    expect(viewpoints[1].perspectiveCamera).toBeDefined();
    expect(viewpoints[1].snapshotData).toEqual(PNG_B);
    expect(warnings.some((w) => w.includes('stale_name.bcfv'))).toBe(true);
  });

  it('falls back to a viewpoint-specific unclaimed snapshot (never shared snapshot.png) and warns when declared snapshot is missing', async () => {
    const topicGuid = '55555555-5555-4555-8555-555555555555';
    const vpA = 'aaaaaaaa-5555-4555-8555-555555555555';
    const vpB = 'bbbbbbbb-5555-4555-8555-555555555555';
    const vpC = 'cccccccc-5555-4555-8555-555555555555';

    const zip = new JSZip();
    zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>');
    zip.file(`${topicGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topicGuid}">
    <Title>Missing declared snapshot fallback</Title>
  </Topic>
  <Viewpoints Guid="${vpA}">
    <Viewpoint>viewpoint.bcfv</Viewpoint>
    <Snapshot>snapshot.png</Snapshot>
  </Viewpoints>
  <Viewpoints Guid="${vpB}">
    <Viewpoint>Viewpoint_${vpB}.bcfv</Viewpoint>
    <Snapshot>missing_b.png</Snapshot>
  </Viewpoints>
  <Viewpoints Guid="${vpC}">
    <Viewpoint>Viewpoint_${vpC}.bcfv</Viewpoint>
    <Snapshot>missing_c.png</Snapshot>
  </Viewpoints>
</Markup>`);
    zip.file(`${topicGuid}/viewpoint.bcfv`, visInfoXml(vpA));
    zip.file(`${topicGuid}/snapshot.png`, PNG_A);
    zip.file(`${topicGuid}/Viewpoint_${vpB}.bcfv`, visInfoXml(vpB));
    zip.file(`${topicGuid}/Snapshot_${vpB}.png`, PNG_B);
    zip.file(`${topicGuid}/Viewpoint_${vpC}.bcfv`, visInfoXml(vpC));

    const warnings: string[] = [];
    const project = await readBCF(await zip.generateAsync({ type: 'nodebuffer' }), {
      onWarning: (msg) => warnings.push(msg),
    });
    const viewpoints = project.topics.get(topicGuid)?.viewpoints ?? [];
    expect(viewpoints.map((vp) => vp.guid)).toEqual([vpA, vpB, vpC]);
    expect(viewpoints[0].snapshotData).toEqual(PNG_A);
    expect(viewpoints[1].snapshotData).toEqual(PNG_B);
    expect(viewpoints[2].snapshot).toBeUndefined();
    expect(warnings.some((w) => w.includes('missing_b.png'))).toBe(true);
    expect(warnings.some((w) => w.includes('missing_c.png'))).toBe(true);
  });

  it('keeps BCF 2.1 viewpoints whose GUIDs differ only by case, each with its own snapshot or none', async () => {
    const topicGuid = '66666666-6666-4666-8666-666666666666';
    const upper = 'ABCDEFAB-6666-4666-8666-ABCDEFABCDEF';
    const lower = upper.toLowerCase();
    const first = 'ffffffff-6666-4666-8666-666666666666';
    const imported = async (viewpoints: BCFViewpoint[]) => {
      const project: BCFProject = {
        version: '2.1',
        topics: new Map([[topicGuid, {
          guid: topicGuid,
          title: 'Case-only GUIDs',
          creationDate: '2026-01-01T00:00:00Z',
          creationAuthor: 'test@example.com',
          comments: [],
          viewpoints,
        }]]),
      };
      const back = await readBCF(await writeBCF(project));
      return back.topics.get(topicGuid)?.viewpoints.map((vp) => [vp.guid, vp.snapshotData]);
    };
    const view = (guid: string, snapshotData?: Uint8Array): BCFViewpoint => ({ guid, perspectiveCamera: CAMERA, snapshotData });

    expect(await imported([view(first), view(upper, PNG_A), view(lower, PNG_B)]))
      .toEqual([[first, undefined], [upper, PNG_A], [lower, PNG_B]]);
    // The snapshot-less one comes first, so a case-folded lookup would take the other's file.
    expect(await imported([view(first, PNG_B), view(lower), view(upper, PNG_A)]))
      .toEqual([[first, PNG_B], [lower, undefined], [upper, PNG_A]]);
  });

  it('matches a .bcfv GUID in another case only when no other declaration names it exactly', async () => {
    const topicGuid = '77777777-7777-4777-8777-777777777777';
    const upper = 'ABCDEFAB-7777-4777-8777-ABCDEFABCDEF';
    const lower = upper.toLowerCase();
    const read = async (declarations: string) => {
      const zip = new JSZip();
      zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>');
      zip.file(`${topicGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topicGuid}"><Title>Mixed case</Title></Topic>
  ${declarations}
</Markup>`);
      zip.file(`${topicGuid}/camera.bcfv`, visInfoXml(upper));
      zip.file(`${topicGuid}/photo_a.png`, PNG_A);
      zip.file(`${topicGuid}/photo_b.png`, PNG_B);
      const project = await readBCF(await zip.generateAsync({ type: 'nodebuffer' }));
      return project.topics.get(topicGuid)?.viewpoints
        .map((vp) => [vp.guid, vp.perspectiveCamera !== undefined, vp.snapshotData]);
    };
    const declare = (guid: string, snapshot: string) =>
      `<Viewpoints Guid="${guid}"><Snapshot>${snapshot}</Snapshot></Viewpoints>`;

    expect(await read(declare(lower, 'photo_a.png'))).toEqual([[upper, true, PNG_A]]);
    expect(await read(declare(lower, 'photo_a.png') + declare(upper, 'photo_b.png')))
      .toEqual([[lower, false, PNG_A], [upper, true, PNG_B]]);
  });

  it('resolves case-variant and missing topic filenames in O(1) without per-topic zip.forEach scans', async () => {
    const zip = new JSZip();
    zip.file('bcf.version', '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"/>');
    for (let i = 1; i <= 30; i++) {
      const tGuid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const vGuid = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      zip.file(`${tGuid}/markup.bcf`, `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${tGuid}"><Title>T${i}</Title></Topic>
  <Viewpoints Guid="${vGuid}">
    <Viewpoint>viewpoint.bcfv</Viewpoint>
    <Snapshot>missing_${i}.png</Snapshot>
  </Viewpoints>
</Markup>`);
      zip.file(`${tGuid}/VIEWPOINT.BCFV`, visInfoXml(vGuid));
      zip.file(`${tGuid}/SNAPSHOT_${vGuid}.PNG`, PNG_A);
    }

    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const origForEach = JSZip.prototype.forEach;
    let forEachCalls = 0;
    vi.spyOn(JSZip.prototype, 'forEach').mockImplementation(function (this: JSZip, cb) {
      forEachCalls++;
      return origForEach.call(this, cb);
    });

    const project = await readBCF(bytes, { onWarning: () => {} });
    expect(project.topics.size).toBe(30);
    for (const topic of project.topics.values()) {
      expect(topic.viewpoints).toHaveLength(1);
      expect(topic.viewpoints[0].snapshotData).toEqual(PNG_A);
    }
    expect(forEachCalls).toBeLessThanOrEqual(6);
  });
});
