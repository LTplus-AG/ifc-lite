/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import JSZip from 'jszip';
import { strToU8, zipSync } from 'fflate';
import { readBCF } from './reader.js';
import { writeBCF } from './writer.js';
import { BCFArchiveFormatError, BCFResourceLimitError } from './archive-errors.js';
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

describe('readBCF large-archive scaling and edge cases', () => {
  it('indexes zip entries in O(E) instead of walking the zip listing once per topic', async () => {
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

  it('handles empty archive, single topic, STORE compression, and 0-byte / non-aligned snapshots identically on Buffer and browser fallback paths', async () => {
    // Empty archive
    const emptyZip = new JSZip();
    emptyZip.file('bcf.version', versionXml('2.1'));
    const emptyProject = await readBCF(new Uint8Array(await emptyZip.generateAsync({ type: 'uint8array' })));
    expect(emptyProject.topics.size).toBe(0);

    // Non-aligned snapshot sizes around 3-byte base64 boundaries and the 24,576-byte chunk boundary
    const sizes = [0, 1, 2, 3, 24_575, 24_576, 24_577, 50_000];
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    const expectedPayloads = new Map<string, Uint8Array>();
    for (let i = 0; i < sizes.length; i++) {
      const tGuid = makeUuid(200 + i);
      const vpGuid = makeUuid(300 + i);
      const payload = deterministicBytes(sizes[i], 0x99 + i);
      expectedPayloads.set(tGuid, payload);
      const compression = i % 2 === 0 ? 'STORE' : 'DEFLATE';
      zip.file(`${tGuid}/markup.bcf`, markupXml(tGuid, `Size ${sizes[i]}`, vpGuid, 'viewpoint.bcfv', 'snapshot.png'), { compression });
      zip.file(`${tGuid}/viewpoint.bcfv`, viewpointXml(vpGuid), { compression });
      zip.file(`${tGuid}/snapshot.png`, payload, { compression });
    }
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));

    const withBuffer = await readBCF(bytes);

    // Exercise the browser chunked-btoa fallback without breaking JSZip's Buffer.isBuffer
    const realReflectGet = Reflect.get;
    vi.spyOn(Reflect, 'get').mockImplementation((target, key, receiver) => {
      if (target === globalThis && key === 'Buffer') return undefined;
      return realReflectGet(target, key, receiver);
    });
    const withoutBuffer = await readBCF(bytes);
    vi.restoreAllMocks();

    expect(withoutBuffer).toEqual(withBuffer);
    for (const [tGuid, expected] of expectedPayloads) {
      const vp = withBuffer.topics.get(tGuid)?.viewpoints[0];
      expect(vp?.snapshotData).toEqual(expected);
      expect(vp?.snapshot).toBe(`data:image/png;base64,${Buffer.from(expected).toString('base64')}`);
    }
  });

  it('rejects a damaged zip and skips a topic with corrupt deflate data while preserving healthy topics', async () => {
    await expect(readBCF(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x01])))
      .rejects.toBeInstanceOf(BCFArchiveFormatError);

    const badGuid = makeUuid(501);
    const okGuid = makeUuid(502);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${badGuid}/markup.bcf`, markupXml(badGuid, 'Corrupt me ' + 'x'.repeat(200)));
    zip.file(`${okGuid}/markup.bcf`, markupXml(okGuid, 'Healthy'));
    const raw = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const marker = new TextEncoder().encode(`${badGuid}/markup.bcf`);
    let found = -1;
    for (let i = 0; i <= raw.length - marker.length; i++) {
      if (marker.every((b, j) => raw[i + j] === b)) { found = i + marker.length; break; }
    }
    expect(found).toBeGreaterThan(0);
    for (let k = 0; k < 16; k++) raw[found + k] ^= 0xff;

    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const project = await readBCF(raw, { onWarning: (message) => warnings.push(message) });
    expect(project.topics.has(badGuid)).toBe(false);
    expect(project.topics.get(okGuid)?.title).toBe('Healthy');
    expect(warnings.some(w => w.includes(`Failed to parse topic ${badGuid}`))).toBe(true);
  });

  it('handles a missing snapshot reference and a 2 MiB single snapshot image cleanly', async () => {
    const tGuid = makeUuid(601);
    const vpGuid = makeUuid(602);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    zip.file(`${tGuid}/markup.bcf`, markupXml(tGuid, 'No snap', vpGuid, 'viewpoint.bcfv', 'missing.png'));
    zip.file(`${tGuid}/viewpoint.bcfv`, viewpointXml(vpGuid));
    const missingSnapProject = await readBCF(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
    const vp = missingSnapProject.topics.get(tGuid)?.viewpoints[0];
    expect(vp?.guid).toBe(vpGuid);
    expect(vp?.snapshot).toBeUndefined();
    expect(vp?.snapshotData).toBeUndefined();

    const bigPng = deterministicBytes(2 * 1024 * 1024, 0xabcdef01);
    const blob = await writeBCF(makeMultiTopicProject(1, bigPng));
    const bigProject = await readBCF(new Uint8Array(await blob.arrayBuffer()));
    const bigVp = bigProject.topics.get(makeUuid(1))?.viewpoints[0];
    expect(bigVp?.snapshotData?.byteLength).toBe(bigPng.byteLength);
    expect(bigVp?.snapshotData).toEqual(bigPng);
    expect(bigVp?.snapshot).toBe(`data:image/png;base64,${Buffer.from(bigPng).toString('base64')}`);
  });

  it('accepts 20,000 entries and rejects 20,001 entries', async () => {
    const entries: Record<string, Uint8Array> = { 'bcf.version': strToU8(versionXml('2.1')) };
    const empty = new Uint8Array(0);
    for (let i = 0; i < 19_999; i++) {
      entries[`pad/${i}.txt`] = empty;
    }
    const atLimit = zipSync(entries, { level: 0 });
    const okProject = await readBCF(atLimit);
    expect(okProject.topics.size).toBe(0);

    entries['pad/overflow.txt'] = empty;
    const overLimit = zipSync(entries, { level: 0 });
    await expect(readBCF(overLimit)).rejects.toBeInstanceOf(BCFResourceLimitError);
  });

  it('aborts at the expansion budget in exact sequential topic order', async () => {
    const t1 = makeUuid(701);
    const t2 = makeUuid(702);
    const t3 = makeUuid(703);
    const zip = new JSZip();
    zip.file('bcf.version', versionXml('2.1'));
    // Topic 1: missing Topic element -> emits warning
    zip.file(`${t1}/markup.bcf`, '<Markup></Markup>');
    // Topic 2: valid markup that inflates past maxExpandedBytes (declared size patched small)
    zip.file(`${t2}/markup.bcf`, `${markupXml(t2, 'Bomb')}${' '.repeat(200_000)}`);
    // Topic 3: would also warn if read concurrently before Topic 2 aborted
    zip.file(`${t3}/markup.bcf`, '<Markup></Markup>');
    const raw = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const dv = new DataView(raw.buffer);
    const nameBytes = new TextEncoder().encode(`${t2}/markup.bcf`);
    const sigs: ReadonlyArray<readonly [number[], number, number]> = [
      [[0x50, 0x4b, 0x03, 0x04], 22, 30],
      [[0x50, 0x4b, 0x01, 0x02], 24, 46],
    ];
    for (const [sig, sizeOff, nameOff] of sigs) {
      for (let i = 0; i <= raw.length - 4; i++) {
        if (raw[i] === sig[0] && raw[i + 1] === sig[1] && raw[i + 2] === sig[2] && raw[i + 3] === sig[3]) {
          if (nameBytes.every((b, j) => raw[i + nameOff + j] === b)) {
            dv.setUint32(i + sizeOff, 50, true);
          }
        }
      }
    }

    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(readBCF(raw, {
      maxExpandedBytes: 50_000,
      onWarning: (message) => warnings.push(message),
    })).rejects.toThrow(/decompressed output exceeds cap/);

    // Topic 1 warned before Topic 2 aborted; Topic 3 was never reached.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(t1);
  });

  it('yields real tasks between topics and inside a large deflate entry without pausing on small files', async () => {
    // 1. Multi-topic archive: advance virtual clock by 4 ms per check -> must yield real tasks periodically
    const multiBlob = await writeBCF(makeMultiTopicProject(10, deterministicBytes(2048)));
    const multiBytes = new Uint8Array(await multiBlob.arrayBuffer());

    let virtualMs = 0;
    let checksSincePause = 0;
    let maxChecksBetweenPauses = 0;
    let pauseCount = 0;
    const realSetTimeout = globalThis.setTimeout;

    vi.spyOn(performance, 'now').mockImplementation(() => {
      checksSincePause++;
      virtualMs += 4;
      return virtualMs;
    });
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 0 || delay === undefined) {
        pauseCount++;
        if (checksSincePause > maxChecksBetweenPauses) maxChecksBetweenPauses = checksSincePause;
        checksSincePause = 0;
      }
      return realSetTimeout(cb, delay, ...args);
    }) as typeof setTimeout);

    const multiProject = await readBCF(multiBytes);
    expect(multiProject.topics.size).toBe(10);
    expect(pauseCount).toBeGreaterThanOrEqual(3);
    expect(maxChecksBetweenPauses).toBeLessThanOrEqual(5);

    // 2. Single large DEFLATE entry (512 KiB): must yield multiple times inside the entry
    vi.restoreAllMocks();
    const bigSnap = deterministicBytes(512 * 1024, 0x4242);
    const singleBlob = await writeBCF(makeMultiTopicProject(1, bigSnap));
    const singleBytes = new Uint8Array(await singleBlob.arrayBuffer());

    virtualMs = 0;
    checksSincePause = 0;
    maxChecksBetweenPauses = 0;
    pauseCount = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      checksSincePause++;
      virtualMs += 5;
      return virtualMs;
    });
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 0 || delay === undefined) {
        pauseCount++;
        if (checksSincePause > maxChecksBetweenPauses) maxChecksBetweenPauses = checksSincePause;
        checksSincePause = 0;
      }
      return realSetTimeout(cb, delay, ...args);
    }) as typeof setTimeout);

    const singleProject = await readBCF(singleBytes);
    expect(singleProject.topics.get(makeUuid(1))?.viewpoints[0]?.snapshotData).toEqual(bigSnap);
    expect(pauseCount).toBeGreaterThanOrEqual(5);
    expect(maxChecksBetweenPauses).toBeLessThanOrEqual(5);

    // 3. Small file (< 12 ms virtual time): zero pauses, zero timer overhead
    vi.restoreAllMocks();
    const smallBlob = await writeBCF(makeMultiTopicProject(2, deterministicBytes(128)));
    const smallBytes = new Uint8Array(await smallBlob.arrayBuffer());

    virtualMs = 0;
    pauseCount = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      virtualMs += 0.1;
      return virtualMs;
    });
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 0 || delay === undefined) pauseCount++;
      return realSetTimeout(cb, delay, ...args);
    }) as typeof setTimeout);

    const smallProject = await readBCF(smallBytes);
    expect(smallProject.topics.size).toBe(2);
    expect(pauseCount).toBe(0);
  });
});
