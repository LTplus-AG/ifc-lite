/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for unreadable BCF topics, viewpoints, snapshots, and
 * comment viewpoint references (#16140).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { readBCF } from './reader.js';

const VERSION_XML = '<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>';

function markupXml(guid: string, title: string, extra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${guid}" TopicType="Issue" TopicStatus="Open">
    <Title>${title}</Title>
    <CreationDate>2026-01-01T00:00:00Z</CreationDate>
    <CreationAuthor>tester@example.com</CreationAuthor>
  </Topic>${extra}
</Markup>`;
}

function corruptDeflatePayload(zipBytes: Uint8Array, entryPath: string): void {
  const nameBytes = new TextEncoder().encode(entryPath);
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  for (let i = 0; i + 30 + nameBytes.length <= zipBytes.length; i++) {
    if (zipBytes[i] !== 0x50 || zipBytes[i + 1] !== 0x4b || zipBytes[i + 2] !== 0x03 || zipBytes[i + 3] !== 0x04) {
      continue;
    }
    const nameLen = dv.getUint16(i + 26, true);
    if (nameLen !== nameBytes.length) continue;
    let matches = true;
    for (let j = 0; j < nameLen; j++) {
      if (zipBytes[i + 30 + j] !== nameBytes[j]) { matches = false; break; }
    }
    if (!matches) continue;
    const extraLen = dv.getUint16(i + 28, true);
    const compSize = dv.getUint32(i + 18, true);
    expect(compSize).toBeGreaterThan(0);
    const dataStart = i + 30 + nameLen + extraLen;
    zipBytes.fill(0xff, dataStart, dataStart + compSize);
    return;
  }
  throw new Error(`local header for ${entryPath} was missing in test archive`);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('damaged default snapshot (#16140)', () => {
  it('keeps the topic and warns when a standalone default snapshot fails to decompress (#16140)', async () => {
    const topicGuid = '11111111-1111-4111-8111-111111111111';
    const zip = new JSZip();
    zip.file('bcf.version', VERSION_XML);
    zip.file(`${topicGuid}/markup.bcf`, markupXml(topicGuid, 'Topic with corrupt default snapshot'));
    zip.file(`${topicGuid}/snapshot.png`, new Uint8Array(64).fill(0x41), { compression: 'DEFLATE' });
    const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    corruptDeflatePayload(bytes, `${topicGuid}/snapshot.png`);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const warnings: Array<{ message: string; kind: 'skipped' | 'version' }> = [];
    const project = await readBCF(bytes, {
      onWarning: (message, kind) => warnings.push({ message, kind }),
    });

    const expected = `Failed to read snapshot ${topicGuid}/snapshot.png:`;
    const topic = project.topics.get(topicGuid);
    expect(topic?.title).toBe('Topic with corrupt default snapshot');
    expect(topic?.viewpoints).toEqual([]);
    expect(warnings).toEqual([{ message: expected, kind: 'skipped' }]);
    expect(warnSpy).toHaveBeenCalledWith(expected, expect.anything());
  });
});
