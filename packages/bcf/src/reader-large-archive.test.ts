/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import JSZip from 'jszip';
import { readBCF } from './reader.js';
import { indexTopicViewpointPaths } from './reader-archive-root.js';
import { writeBCF } from './writer.js';
import type { BCFProject, BCFTopic } from './types.js';

function versionXml(versionId = '2.1'): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Version VersionId="${versionId}"><DetailedVersion>${versionId}</DetailedVersion></Version>`;
}

function markupXml(guid: string, title: string, vpGuid?: string, vpFile = 'viewpoint.bcfv', snapshotFile?: string): string {
  const vpBlock = vpGuid
    ? `<Viewpoints Guid="${vpGuid}"><Viewpoint>${vpFile}</Viewpoint>${snapshotFile ? `<Snapshot>${snapshotFile}</Snapshot>` : ''}</Viewpoints>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Markup><Topic Guid="${guid}"><Title>${title}</Title></Topic>${vpBlock}</Markup>`;
}

function viewpointXml(vpGuid: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><VisualizationInfo Guid="${vpGuid}"><Components/></VisualizationInfo>`;
}

function deterministicBytes(length: number, seedInit = 0x12345678): Uint8Array {
  const out = new Uint8Array(length);
  if (length >= 8) {
    out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  }
  let seed = seedInit >>> 0;
  for (let i = Math.min(8, length); i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[i] = (seed >>> 24) & 0xff;
  }
  return out;
}

function makeUuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function makeMultiTopicProject(topicCount: number, snapshotBytes?: Uint8Array): BCFProject {
  const topics = new Map<string, BCFTopic>();
  for (let i = 0; i < topicCount; i++) {
    const guid = makeUuid(i + 1);
    const vpGuid = makeUuid(1_000_000 + i + 1);
    topics.set(guid, {
      guid,
      title: `Topic ${i + 1}`,
      creationDate: '2026-01-15T10:00:00Z',
      creationAuthor: 'coord@example.com',
      comments: [],
      viewpoints: [{
        guid: vpGuid,
        perspectiveCamera: {
          cameraViewPoint: { x: 1, y: 2, z: 3 },
          cameraDirection: { x: 0, y: 1, z: 0 },
          cameraUpVector: { x: 0, y: 0, z: 1 },
          fieldOfView: 60,
        },
        ...(snapshotBytes ? { snapshotData: snapshotBytes } : {}),
      }],
    });
  }
  return { version: '2.1', projectId: makeUuid(9_999_999), name: 'Large BCF', topics };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readBCF on archives with many topics', () => {
  it('walks the archive listing a fixed number of times, not once per topic', async () => {
    const topicCount = 100;
    const blob = await writeBCF(makeMultiTopicProject(topicCount, deterministicBytes(256)));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const expectedEntries = topicCount * 3 + 2; // markup + bcfv + snapshot per topic + bcf.version + project.bcfp

    const originalForEach = JSZip.prototype.forEach;
    let forEachCalls = 0;
    let entriesVisited = 0;
    vi.spyOn(JSZip.prototype, 'forEach').mockImplementation(function (this: JSZip, callback) {
      forEachCalls++;
      return originalForEach.call(this, (relativePath, file) => {
        entriesVisited++;
        return callback(relativePath, file);
      });
    });

    const project = await readBCF(bytes);

    expect(project.topics.size).toBe(topicCount);
    // On main, parseViewpoints called zip.forEach inside every topic (>100 calls, >30,000 visits).
    expect(forEachCalls).toBeLessThanOrEqual(6);
    expect(entriesVisited).toBeLessThanOrEqual(expectedEntries * 6);
  });

  it('preserves exact topic order, viewpoint order, warning order, duplicate Guids, case-insensitive .BCFV, and nested folders', async () => {
    const guid1 = makeUuid(1);
    const guid2 = makeUuid(2);
    const guidNested = makeUuid(3);
    const vpA = makeUuid(101);
    const vpB = makeUuid(102);
    const vpNested = makeUuid(103);

    const zip = new JSZip();
    zip.file('Root/Sub/bcf.version', versionXml('2.1'));
    // First topic has two viewpoints with mixed-case .BCFV extensions
    zip.file(`Root/Sub/t1/markup.bcf`, markupXml(guid1, 'First'));
    zip.file(`Root/Sub/t1/vp-a.BCFV`, viewpointXml(vpA));
    zip.file(`Root/Sub/t1/vp-b.bcfv`, viewpointXml(vpB));
    // Nested topic inside t1: both t1 and t1/child match t1/child/nested.BCFV just like startsWith
    zip.file(`Root/Sub/t1/child/Markup.BCF`, markupXml(guidNested, 'Nested'));
    zip.file(`Root/Sub/t1/child/nested.BCFV`, viewpointXml(vpNested));
    // Duplicate of guid1: must warn and keep First
    zip.file(`Root/Sub/t1-dup/markup.bcf`, markupXml(guid1, 'Duplicate'));
    // Distinct topic after duplicate
    zip.file(`Root/Sub/t2/markup.bcf`, markupXml(guid2, 'Second'));

    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const project = await readBCF(bytes, { onWarning: (message) => warnings.push(message) });

    expect([...project.topics.keys()]).toEqual([guid1, guidNested, guid2]);
    expect(project.topics.get(guid1)?.title).toBe('First');
    expect(project.topics.get(guid1)?.viewpoints.map(v => v.guid)).toEqual([vpA, vpB, vpNested]);
    expect(project.topics.get(guidNested)?.viewpoints.map(v => v.guid)).toEqual([vpNested]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Duplicate topic Guid/);
  });

  it('encodes snapshots of every length around the base64 and chunk boundaries', async () => {
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    const expected = new Map<string, Uint8Array>();
    [0, 1, 2, 3, 12_287, 12_288, 12_289, 50_000].forEach((size, i) => {
      const guid = makeUuid(200 + i);
      const payload = deterministicBytes(size, 0x99 + i);
      const compression = i % 2 === 0 ? 'STORE' : 'DEFLATE';
      expected.set(guid, payload);
      zip.file(`${guid}/markup.bcf`, markupXml(guid, `Size ${size}`, makeUuid(300 + i), 'viewpoint.bcfv', 'snapshot.png'));
      zip.file(`${guid}/viewpoint.bcfv`, viewpointXml(makeUuid(300 + i)));
      zip.file(`${guid}/snapshot.png`, payload, { compression });
    });

    const project = await readBCF(await zip.generateAsync({ type: 'uint8array' }));

    for (const [guid, payload] of expected) {
      const view = project.topics.get(guid)?.viewpoints[0];
      expect(view?.snapshotData).toEqual(payload);
      expect(view?.snapshot).toBe(`data:image/png;base64,${Buffer.from(payload).toString('base64')}`);
    }
  });

  it('ignores a viewpoint path of thousands of segments outside every topic folder', async () => {
    const guid = makeUuid(1);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${guid}/markup.bcf`, markupXml(guid, 'Only'));
    zip.file(`${guid}/a.bcfv`, viewpointXml(makeUuid(2)));
    zip.file(`${'x/'.repeat(12_000)}v.bcfv`, viewpointXml(makeUuid(3)), { createFolders: false });
    const bytes = await zip.generateAsync({ type: 'uint8array' });

    const project = await readBCF(bytes);

    expect(project.topics.get(guid)?.viewpoints.map(v => v.guid)).toEqual([makeUuid(2)]);
  });

  it('cuts a viewpoint path once per folder length, not once per segment', () => {
    const zip = new JSZip();
    const inside = 't1/a.bcfv';
    zip.file(inside, '');
    zip.file(`${'x/'.repeat(12_000)}v.bcfv`, '', { createFolders: false });
    let cut = 0;
    const slice = String.prototype.slice;
    const substring = String.prototype.substring;
    vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, from, to) {
      const part = slice.call(this, from, to);
      cut += part.length;
      return part;
    });
    vi.spyOn(String.prototype, 'substring').mockImplementation(function (this: string, from, to) {
      const part = substring.call(this, from, to);
      cut += part.length;
      return part;
    });

    const paths = indexTopicViewpointPaths(zip, ['t1', 't2']);
    vi.restoreAllMocks();

    expect([...paths]).toEqual([['t1', [inside]], ['t2', []]]);
    // JSZip cuts each path once itself. A cut per segment adds up to 144 million characters.
    expect(cut).toBeLessThan(100_000);
  });
});
