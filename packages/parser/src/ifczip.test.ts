/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { crc32 } from './crc32.js';
import {
  isZipBuffer,
  unwrapIfcZip,
  unwrapIfcZipWithLimit,
  unwrapIfcZipView,
  unwrapIfcZipWithResources,
} from './ifczip.js';

const STEP_HEADER = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;";

async function makeZip(entries: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function makeDeflatedZip(entries: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

function forgeCentralUncompressedSize(buffer: ArrayBuffer, size: number): ArrayBuffer {
  const bytes = new Uint8Array(buffer.slice(0));
  const view = new DataView(bytes.buffer);
  for (let offset = 0; offset <= bytes.byteLength - 28; offset++) {
    if (view.getUint32(offset, true) === 0x02014b50) {
      view.setUint32(offset + 24, size, true);
      return bytes.buffer;
    }
  }
  throw new Error('test ZIP has no central-directory entry');
}

/** Forge the central-directory uncompressed size of the entry named `name`. */
function forgeCentralSizeOf(buffer: ArrayBuffer, name: string, size: number): ArrayBuffer {
  const bytes = new Uint8Array(buffer.slice(0));
  const view = new DataView(bytes.buffer);
  for (let offset = 0; offset <= bytes.byteLength - 46; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    const nameLength = view.getUint16(offset + 28, true);
    if (new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength)) === name) {
      view.setUint32(offset + 24, size, true);
      return bytes.buffer;
    }
  }
  throw new Error(`test ZIP has no central entry named ${name}`);
}

/** Flip one bit of the stored text `marker`, as a bad copy or disk would. */
function damageStored(buffer: ArrayBuffer, marker: string): ArrayBuffer {
  const bytes = new Uint8Array(buffer.slice(0));
  const at = new TextDecoder('latin1').decode(bytes).indexOf(marker);
  if (at < 0) throw new Error(`test ZIP does not store "${marker}"`);
  bytes[at] ^= 1;
  return bytes.buffer;
}

function forgeEndRecord(buffer: ArrayBuffer, mutate: (view: DataView, offset: number) => void): ArrayBuffer {
  const bytes = new Uint8Array(buffer.slice(0));
  const view = new DataView(bytes.buffer);
  for (let offset = bytes.byteLength - 22; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      mutate(view, offset);
      return bytes.buffer;
    }
  }
  throw new Error('test ZIP has no end-of-central-directory record');
}

/** The single central record of a one-entry test ZIP. */
function centralRecordOf(zip: Uint8Array): { central: number; record: Uint8Array } {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let offset = 0; offset <= zip.byteLength - 46; offset++) {
    if (view.getUint32(offset, true) === 0x02014b50) {
      const end = offset + 46 + view.getUint16(offset + 28, true)
        + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      return { central: offset, record: zip.slice(offset, end) };
    }
  }
  throw new Error('test ZIP has no central-directory entry');
}

/** `prefix` (local headers and data), then `copies` of `record` as the
 * central directory, then an end record pointing at it. */
function withDirectory(prefix: Uint8Array, record: Uint8Array, copies: number, comment = new Uint8Array(0)): ArrayBuffer {
  const out = new Uint8Array(prefix.byteLength + record.byteLength * copies + 22 + comment.byteLength);
  out.set(prefix);
  for (let i = 0; i < copies; i++) out.set(record, prefix.byteLength + i * record.byteLength);
  const end = prefix.byteLength + record.byteLength * copies;
  const view = new DataView(out.buffer);
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, Math.min(copies, 0xfffe), true);
  view.setUint16(end + 10, Math.min(copies, 0xfffe), true);
  view.setUint32(end + 12, record.byteLength * copies, true);
  view.setUint32(end + 16, prefix.byteLength, true);
  view.setUint16(end + 20, comment.byteLength, true);
  out.set(comment, end + 22);
  return out.buffer;
}

function toArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('isZipBuffer', () => {
  it('is false for a plain STEP file', () => {
    expect(isZipBuffer(toArrayBuffer(STEP_HEADER))).toBe(false);
  });

  it('is false for a buffer shorter than 4 bytes', () => {
    expect(isZipBuffer(new Uint8Array([0x50, 0x4b]).buffer)).toBe(false);
  });

  it('is true for the zip local-file-header signature', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    expect(isZipBuffer(zip)).toBe(true);
  });
});

describe('unwrapIfcZip', () => {
  it('returns non-zip buffers unchanged', async () => {
    const buffer = toArrayBuffer(STEP_HEADER);
    const result = await unwrapIfcZip(buffer);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('extracts the single .ifc entry from an .ifcZIP container', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('is case-insensitive and matches .ifcxml too, from a nested path', async () => {
    const zip = await makeZip({ 'nested/dir/Model.IFCXML': '<ifcXML/>' });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe('<ifcXML/>');
  });

  it('ignores referenced resources alongside the model entry', async () => {
    const zip = await makeZip({
      'model.ifc': STEP_HEADER,
      'resources/texture.png': 'not-a-real-png-but-fine-for-this-test',
    });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('throws when the archive has no .ifc/.ifcxml entry', async () => {
    const zip = await makeZip({ 'readme.txt': 'hello' });
    await expect(unwrapIfcZip(zip)).rejects.toThrow(/no \.ifc\/\.ifcxml entry/);
  });

  it('throws when the archive has multiple model entries (ambiguous)', async () => {
    const zip = await makeZip({ 'a.ifc': STEP_HEADER, 'b.ifc': STEP_HEADER });
    await expect(unwrapIfcZip(zip)).rejects.toThrow(/expected exactly one/);
  });

  // macOS Finder adds an AppleDouble sidecar per entry when compressing, and it
  // keeps the original extension - so `__MACOSX/._model.ifc` counted as a second
  // model and EVERY Mac-made archive was rejected as ambiguous (#2812, reported
  // from production).
  it('ignores the __MACOSX AppleDouble sidecar macOS adds when zipping', async () => {
    const zip = await makeZip({
      'model.ifc': STEP_HEADER,
      '__MACOSX/._model.ifc': 'AppleDouble resource fork bytes',
    });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('ignores a bare ._ sidecar left beside its original by a rezip', async () => {
    // Several unzip/rezip round trips drop the __MACOSX/ directory but keep the
    // `._` file next to the original, so the prefix alone is not enough.
    const zip = await makeZip({
      'model.ifc': STEP_HEADER,
      '._model.ifc': 'AppleDouble resource fork bytes',
    });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('ignores a sidecar in a nested folder', async () => {
    const zip = await makeZip({
      'project/model.ifc': STEP_HEADER,
      'project/__MACOSX/._model.ifc': 'AppleDouble resource fork bytes',
    });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('finds a genuine model inside a folder that happens to be named __MACOSX', async () => {
    // The sidecar test is the BASENAME, not the directory. Matching the folder
    // name would drop a real model for anyone whose archive contains a folder
    // called that - a silent data loss traded for a redundant check, since
    // every real sidecar is already `._`-prefixed.
    const zip = await makeZip({ '__MACOSX/model.ifc': STEP_HEADER });
    const result = await unwrapIfcZip(zip);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('still rejects two GENUINE models, so the sidecar filter did not weaken the guard', async () => {
    // The ambiguity error exists for a reason; skipping sidecars must not skip
    // a real second model that happens to sit in a folder.
    const zip = await makeZip({
      'a.ifc': STEP_HEADER,
      'nested/b.ifc': STEP_HEADER,
    });
    await expect(unwrapIfcZip(zip)).rejects.toThrow(/expected exactly one/);
  });

  it('still reports NO model when the archive holds only a sidecar', async () => {
    // A sidecar is not a model, so this must be the "nothing to parse" error
    // rather than silently unwrapping resource-fork bytes as a model.
    const zip = await makeZip({ '__MACOSX/._model.ifc': 'AppleDouble bytes' });
    await expect(unwrapIfcZip(zip)).rejects.toThrow(/no \.ifc\/\.ifcxml entry/);
  });

  it('rejects a model entry whose declared uncompressed size exceeds the limit (zip-bomb guard)', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    // STEP_HEADER is ~60 bytes; a 10-byte limit forces the guard to fire
    // without needing a real multi-gigabyte fixture.
    await expect(unwrapIfcZipWithLimit(zip, 10)).rejects.toThrow(/refusing to decompress/);
  });

  // #13606: generic callers must not materialize unbounded archive metadata
  // or let forged sizes drive allocation.
  it('refuses a declared size its compressed data cannot produce', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeCentralUncompressedSize(zip, 512 * 1024 * 1024 + 1);
    await expect(unwrapIfcZip(forged)).rejects.toThrow(/compressed data cannot produce/);
  });

  it('accepts an Infinity caller limit', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const result = await unwrapIfcZipWithResources(zip, Number.POSITIVE_INFINITY);
    expect(new TextDecoder().decode(result.model)).toBe(STEP_HEADER);
  });

  it('reads 2 GiB+ sizes as unsigned and refuses them before allocating', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeCentralUncompressedSize(zip, 0x80000000);
    await expect(unwrapIfcZip(forged)).rejects.toThrow(/2 GiB or larger/);
  });

  it('resolves a per-entry ZIP64 local-header offset like JSZip', async () => {
    const zip = new Uint8Array(await makeZip({ 'Room.ifc': STEP_HEADER }));
    const view = new DataView(zip.buffer);
    let central = -1;
    for (let offset = 0; offset <= zip.byteLength - 46; offset++) {
      if (view.getUint32(offset, true) === 0x02014b50) { central = offset; break; }
    }
    // Re-emit the central record under a longer central name, with the
    // offset sentinel and a ZIP64 extra field holding the real offset (0).
    const centralName = new TextEncoder().encode('central-Room.ifc');
    const record = new Uint8Array(46 + centralName.byteLength + 12);
    record.set(zip.subarray(central, central + 46));
    record.set(centralName, 46);
    const recordView = new DataView(record.buffer);
    recordView.setUint16(28, centralName.byteLength, true);
    recordView.setUint16(30, 12, true);
    recordView.setUint32(42, 0xffffffff, true);
    recordView.setUint16(46 + centralName.byteLength, 0x0001, true);
    recordView.setUint16(48 + centralName.byteLength, 8, true);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, 1, true);
    endView.setUint16(10, 1, true);
    endView.setUint32(12, record.byteLength, true);
    endView.setUint32(16, central, true);
    const rebuilt = new Uint8Array(central + record.byteLength + end.byteLength);
    rebuilt.set(zip.subarray(0, central));
    rebuilt.set(record, central);
    rebuilt.set(end, central + record.byteLength);
    expect(new TextDecoder().decode(await unwrapIfcZip(rebuilt.buffer))).toBe(STEP_HEADER);

    // A ZIP64 value JSZip would truncate to 32 bits is refused.
    const wide = rebuilt.slice();
    new DataView(wide.buffer).setUint32(central + 46 + centralName.byteLength + 8, 1, true);
    await expect(unwrapIfcZip(wide.buffer)).rejects.toThrow(/ZIP64 values of 4 GiB or more are unsupported/);
  });

  it('follows a ZIP64 end record written for a small archive, as JSZip does', async () => {
    // `zip -fz` style: the classic end record holds sentinels and the real
    // bounds live in a ZIP64 end record and locator.
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const view = new DataView(zip.buffer);
    const endRecord = zip.byteLength - 22;
    const entries = view.getUint16(endRecord + 10, true);
    const directoryBytes = view.getUint32(endRecord + 12, true);
    const directoryOffset = view.getUint32(endRecord + 16, true);
    const build = (entryCount: number) => {
      const out = new Uint8Array(endRecord + 56 + 20 + 22);
      out.set(zip.subarray(0, endRecord));
      const o = new DataView(out.buffer);
      const record = endRecord;
      o.setUint32(record, 0x06064b50, true);
      o.setUint32(record + 4, 44, true);
      o.setUint32(record + 24, entryCount, true);
      o.setUint32(record + 32, entryCount, true);
      o.setUint32(record + 40, directoryBytes, true);
      o.setUint32(record + 48, directoryOffset, true);
      const locator = record + 56;
      o.setUint32(locator, 0x07064b50, true);
      o.setUint32(locator + 8, record, true);
      o.setUint32(locator + 16, 1, true);
      const end = locator + 20;
      o.setUint32(end, 0x06054b50, true);
      o.setUint16(end + 8, 0xffff, true);
      o.setUint16(end + 10, 0xffff, true);
      o.setUint32(end + 12, 0xffffffff, true);
      o.setUint32(end + 16, 0xffffffff, true);
      return out.buffer;
    };
    expect(new TextDecoder().decode(await unwrapIfcZip(build(entries)))).toBe(STEP_HEADER);

    // A locator offset JSZip would truncate to a different record is refused.
    const wide = new Uint8Array(build(entries));
    new DataView(wide.buffer).setUint32(endRecord + 56 + 12, 1, true);
    await expect(unwrapIfcZip(wide.buffer)).rejects.toThrow(/ZIP64 values of 4 GiB or more are unsupported/);
  });

  // #13606: the validator must follow the same ZIP64 record JSZip does.
  it('finds a ZIP64 end record behind prepended data, as JSZip does for `zip -fz` stubs', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const view = new DataView(zip.buffer);
    const endRecord = zip.byteLength - 22;
    const out = new Uint8Array(16 + endRecord + 56 + 20 + 22);
    // The stub starts with a local-header signature so `isZipBuffer` admits it.
    out.set([0x50, 0x4b, 0x03, 0x04]);
    out.set(zip.subarray(0, endRecord), 16);
    const o = new DataView(out.buffer);
    const record = 16 + endRecord;
    o.setUint32(record, 0x06064b50, true);
    o.setUint32(record + 4, 44, true);
    o.setUint32(record + 24, 1, true);
    o.setUint32(record + 32, 1, true);
    o.setUint32(record + 40, view.getUint32(endRecord + 12, true), true);
    o.setUint32(record + 48, view.getUint32(endRecord + 16, true), true);
    const locator = record + 56;
    o.setUint32(locator, 0x07064b50, true);
    // Unshifted, so it misses the record by the stub length; JSZip then
    // falls back to the last ZIP64 end-record signature.
    o.setUint32(locator + 8, endRecord, true);
    o.setUint32(locator + 16, 1, true);
    const end = locator + 20;
    o.setUint32(end, 0x06054b50, true);
    o.setUint16(end + 8, 0xffff, true);
    o.setUint16(end + 10, 0xffff, true);
    o.setUint32(end + 12, 0xffffffff, true);
    o.setUint32(end + 16, 0xffffffff, true);
    expect(new TextDecoder().decode(await unwrapIfcZip(out.buffer))).toBe(STEP_HEADER);
  });

  it('bounds local file names shared by many central entries', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    // 300 central entries all naming one local header that claims a
    // 65535-byte name: about 19 MiB of local names JSZip would decode.
    const prefix = zip.slice(0, central);
    new DataView(prefix.buffer).setUint16(26, 0xffff, true);
    await expect(unwrapIfcZip(withDirectory(prefix, record, 300))).rejects.toThrow(/local file names exceed the 16 MiB limit/);
  });

  it('rejects central-directory extra fields over the 1 MiB budget', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    // 17 copies, each with a 65535-byte extra block, stay under the 16 MiB
    // directory cap but exceed the 1 MiB extra-field budget.
    const nameEnd = 46 + new DataView(record.buffer).getUint16(28, true);
    const extended = new Uint8Array(nameEnd + 0xffff);
    extended.set(record.subarray(0, nameEnd));
    const extendedView = new DataView(extended.buffer);
    extendedView.setUint16(30, 0xffff, true);
    extendedView.setUint16(32, 0, true);
    await expect(unwrapIfcZip(withDirectory(zip.subarray(0, central), extended, 17)))
      .rejects.toThrow(/extra fields exceed the 1 MiB limit/);
  });

  it('bounds a deflated entry by the maximum DEFLATE ratio before allocating', async () => {
    const zip = await makeDeflatedZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeCentralUncompressedSize(zip, 64 * 1024 * 1024);
    await expect(unwrapIfcZip(forged)).rejects.toThrow(/compressed data cannot produce/);
  });

  it('rejects a stored model whose declared size differs from its stored bytes', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeCentralUncompressedSize(zip, STEP_HEADER.length + 10);
    await expect(unwrapIfcZip(forged)).rejects.toThrow(/compressed data cannot produce/);
  });

  it('rejects a deflated model shorter than its declared size', async () => {
    const zip = await makeDeflatedZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeCentralUncompressedSize(zip, STEP_HEADER.length + 10);
    await expect(unwrapIfcZip(forged)).rejects.toThrow(/not its declared|shorter than its declared/);
  });

  it('skips an image whose declared size is forged and still loads the model', async () => {
    const zip = new JSZip();
    zip.file('texture.png', 'not really a png');
    zip.file('model.ifc', STEP_HEADER);
    const forged = forgeCentralUncompressedSize(await zip.generateAsync({ type: 'arraybuffer' }), 64 * 1024 * 1024);
    const result = await unwrapIfcZipWithResources(forged);
    expect(new TextDecoder().decode(result.model)).toBe(STEP_HEADER);
    expect(result.resources.size).toBe(0);
    expect(result.resourcesIncomplete).toBe(true);
  });

  // #13606: JSZip reads an extra field's full length even past the entry's
  // extra region and decodes a Unicode path field of up to 64 KiB, so those
  // bytes count toward the extra-field budget.
  it('charges extra fields that run past their extra-field region to the 1 MiB budget', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    const nameEnd = 46 + new DataView(record.buffer).getUint16(28, true);
    const extended = new Uint8Array(nameEnd + 5);
    extended.set(record.subarray(0, nameEnd));
    const extendedView = new DataView(extended.buffer);
    extendedView.setUint16(30, 5, true);
    extendedView.setUint16(32, 0, true);
    extendedView.setUint16(nameEnd, 0x7075, true);
    extendedView.setUint16(nameEnd + 2, 0xffff, true);
    extended[nameEnd + 4] = 1;
    // Each entry declares 5 extra bytes but makes JSZip read 65539. A
    // trailing comment gives JSZip those bytes, so 15 entries (983,085
    // bytes) still load and 16 (1,048,624) pass the 1 MiB budget.
    const copies = (n: number) => withDirectory(zip.subarray(0, central), extended, n, new Uint8Array(0xffff));
    expect(new TextDecoder().decode(await unwrapIfcZip(copies(15)))).toBe(STEP_HEADER);
    await expect(unwrapIfcZip(copies(16))).rejects.toThrow(/extra fields exceed the 1 MiB limit/);
  });

  // #13606: the entry cap is inclusive.
  it('accepts exactly the central-entry cap', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    // 4096 copies of one entry pass the cap; JSZip keeps one per name.
    const result = await unwrapIfcZip(withDirectory(zip.subarray(0, central), record, 4096));
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('rejects more central entries than the cap before JSZip materializes them', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    await expect(unwrapIfcZip(withDirectory(zip.subarray(0, central), record, 4097))).rejects.toThrow(/more than 4096 entries/);
  });

  it('tolerates an end-record entry count JSZip ignores', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const forged = forgeEndRecord(zip, (view, offset) => {
      view.setUint16(offset + 8, 3, true);
      view.setUint16(offset + 10, 3, true);
    });
    expect(new TextDecoder().decode(await unwrapIfcZip(forged))).toBe(STEP_HEADER);
  });

  it('rejects a central directory over 16 MiB before JSZip loads it', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { central, record } = centralRecordOf(zip);
    // Each copy carries a 65535-byte file comment: 257 copies pass 16 MiB.
    const commented = new Uint8Array(record.byteLength + 0xffff);
    commented.set(record);
    new DataView(commented.buffer).setUint16(32, 0xffff, true);
    await expect(unwrapIfcZip(withDirectory(zip.subarray(0, central), commented, 257)))
      .rejects.toThrow(/central directory exceeds the 16 MiB limit/);
  });

  it('accepts trailing bytes after the end record, as JSZip does', async () => {
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const padded = new Uint8Array(zip.byteLength + 1);
    padded.set(zip);
    expect(new TextDecoder().decode(await unwrapIfcZip(padded.buffer))).toBe(STEP_HEADER);
  });

  it('validates the same end record JSZip parses when a fake one hides in the comment', async () => {
    // The real end record's comment holds a forged directory (300 entries
    // naming one local header that claims a 65535-byte name) and a fake end
    // record pointing at it. JSZip parses the fake one, so must the guard.
    const zip = new Uint8Array(await makeZip({ 'model.ifc': STEP_HEADER }));
    const { record } = centralRecordOf(zip);
    const realEnd = zip.byteLength - 22;
    const commentStart = realEnd + 22;
    const forgedDirectory = new Uint8Array(record.byteLength * 300);
    for (let i = 0; i < 300; i++) forgedDirectory.set(record, i * record.byteLength);
    const fakeEnd = new Uint8Array(22);
    const fakeView = new DataView(fakeEnd.buffer);
    fakeView.setUint32(0, 0x06054b50, true);
    fakeView.setUint32(12, forgedDirectory.byteLength, true);
    fakeView.setUint32(16, commentStart, true);
    const comment = new Uint8Array(forgedDirectory.byteLength + fakeEnd.byteLength);
    comment.set(forgedDirectory);
    comment.set(fakeEnd, forgedDirectory.byteLength);
    const forged = new Uint8Array(zip.byteLength + comment.byteLength);
    forged.set(zip);
    forged.set(comment, zip.byteLength);
    const view = new DataView(forged.buffer);
    view.setUint16(realEnd + 20, comment.byteLength, true);
    view.setUint16(26, 0xffff, true);
    await expect(unwrapIfcZip(forged.buffer)).rejects.toThrow(/local file names exceed the 16 MiB limit/);
  });

  it('extracts zero-byte model and image entries', async () => {
    const zip = new JSZip();
    zip.file('model.ifc', '');
    zip.file('empty.png', new Uint8Array(0));
    const result = await unwrapIfcZipWithResources(await zip.generateAsync({ type: 'arraybuffer' }));
    expect(result.model.byteLength).toBe(0);
    expect(result.resources.get('empty.png')?.byteLength).toBe(0);
    expect(result.resourcesIncomplete).toBe(false);
  });

  it('skips a deflated image shorter than its declared size and still loads the model', async () => {
    const zip = new JSZip();
    zip.file('texture.png', 'x'.repeat(5000));
    zip.file('model.ifc', STEP_HEADER);
    zip.file('later.png', 'kept');
    const deflated = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    const result = await unwrapIfcZipWithResources(forgeCentralUncompressedSize(deflated, 6000));
    expect(new TextDecoder().decode(result.model)).toBe(STEP_HEADER);
    expect(result.resources.has('texture.png')).toBe(false);
    expect(result.resources.has('later.png')).toBe(true);
    expect(result.resourcesIncomplete).toBe(true);
  });

  // #13606: forged images must not reset the aggregate image budget.
  it('charges failed image attempts against the aggregate image budget', async () => {
    // Incompressible bytes, so the DEFLATE ratio bound admits a 256 MiB
    // declared size; each forged image allocates that much, then comes up short.
    const noise = new Uint8Array(300 * 1024);
    let state = 0x9e3779b9;
    for (let i = 0; i < noise.length; i++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      noise[i] = state & 0xff;
    }
    const zip = new JSZip();
    zip.file('model.ifc', STEP_HEADER);
    zip.file('a.png', noise);
    zip.file('b.png', noise);
    zip.file('later.png', 'kept');
    let archive = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    archive = forgeCentralSizeOf(archive, 'a.png', 256 * 1024 * 1024);
    archive = forgeCentralSizeOf(archive, 'b.png', 256 * 1024 * 1024);
    const result = await unwrapIfcZipWithResources(archive);
    expect(new TextDecoder().decode(result.model)).toBe(STEP_HEADER);
    // The two failures spent the whole 512 MiB budget, so nothing more loads.
    expect(result.resources.has('later.png')).toBe(false);
    expect(result.resourcesIncomplete).toBe(true);
  });

  // #13606: the per-image cap refuses before allocating, so an oversized
  // image costs the aggregate budget nothing.
  it('refuses an image over 256 MiB before allocating it', async () => {
    const noise = new Uint8Array(300 * 1024);
    let state = 0x9e3779b9;
    for (let i = 0; i < noise.length; i++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      noise[i] = state & 0xff;
    }
    const zip = new JSZip();
    zip.file('model.ifc', STEP_HEADER);
    zip.file('a.png', noise);
    zip.file('b.png', noise);
    zip.file('later.png', 'kept');
    let archive = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    archive = forgeCentralSizeOf(archive, 'a.png', 256 * 1024 * 1024 + 1);
    archive = forgeCentralSizeOf(archive, 'b.png', 256 * 1024 * 1024 - 1);
    const result = await unwrapIfcZipWithResources(archive);
    // b.png allocates and fails, charging 256 MiB - 1. Without the cap a.png
    // would also allocate, the two would exhaust the 512 MiB budget, and
    // later.png would be skipped.
    expect(result.resources.has('a.png')).toBe(false);
    expect(result.resources.has('later.png')).toBe(true);
    expect(result.resourcesIncomplete).toBe(true);
  });

  it('aborts inflation when forged metadata understates the actual model size', async () => {
    const expanded = `${STEP_HEADER}\n${' '.repeat(1024 * 1024)}`;
    const zip = await makeDeflatedZip({ 'model.ifc': expanded });
    const forged = forgeCentralUncompressedSize(zip, 16);
    await expect(unwrapIfcZipWithLimit(forged, 4096)).rejects.toThrow(/extracted entry.*exceeds/);
  });

  // #13606: the model limit is inclusive.
  it('allows a model entry exactly at the size limit', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const result = await unwrapIfcZipWithLimit(zip, STEP_HEADER.length);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('allows a model entry within the size limit', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const result = await unwrapIfcZipWithLimit(zip, STEP_HEADER.length + 1);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });
});

describe('unwrapIfcZipView', () => {
  it('unwraps a Uint8Array view that does not span its whole backing buffer', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER });
    const zipBytes = new Uint8Array(zip);
    // Pad the backing buffer so the view is a slice, not the whole thing —
    // exercises the byteOffset/byteLength handling.
    const padded = new Uint8Array(zipBytes.length + 16);
    padded.set(zipBytes, 8);
    const view = padded.subarray(8, 8 + zipBytes.length);

    const result = await unwrapIfcZipView(view);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('passes non-zip views through unchanged', async () => {
    const bytes = new TextEncoder().encode(STEP_HEADER);
    const result = await unwrapIfcZipView(bytes);
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
  });

  it('does not copy the backing buffer for a non-zip full-span view', async () => {
    // A fresh Uint8Array spans its whole ArrayBuffer (byteOffset 0, full
    // length) — the common CLI/MCP case for a real IFC file. The view's
    // backing buffer must be returned as-is, not a fresh copy.
    const bytes = new TextEncoder().encode(STEP_HEADER);
    const result = await unwrapIfcZipView(bytes);
    expect(result).toBe(bytes.buffer);
  });

  it('slices a non-zip view that does not span its whole backing buffer', async () => {
    const inner = new TextEncoder().encode(STEP_HEADER);
    const padded = new Uint8Array(inner.length + 16);
    padded.set(inner, 8);
    const view = padded.subarray(8, 8 + inner.length);

    const result = await unwrapIfcZipView(view);
    // Correct bytes, and a fresh buffer sized exactly to the view (not the
    // padded backing buffer).
    expect(new TextDecoder().decode(result)).toBe(STEP_HEADER);
    expect(result.byteLength).toBe(inner.length);
    expect(result).not.toBe(padded.buffer);
  });
});

describe('unwrapIfcZipWithResources (#1781)', () => {
  it('returns non-zip buffers unchanged with an empty resource map', async () => {
    const buffer = toArrayBuffer(STEP_HEADER);
    const { model, resources } = await unwrapIfcZipWithResources(buffer);
    expect(new TextDecoder().decode(model)).toBe(STEP_HEADER);
    expect(resources.size).toBe(0);
  });

  it('extracts sibling raster images keyed by lowercased basename', async () => {
    const zip = await makeZip({
      'model.ifc': STEP_HEADER,
      'Textures/Wood_Grain.JPG': 'jpg-bytes',
      'brick.jpeg': 'jpeg-bytes',
      'logo.png': 'png-bytes',
      'readme.txt': 'not an image',
    });
    const { model, resources } = await unwrapIfcZipWithResources(zip);
    expect(new TextDecoder().decode(model)).toBe(STEP_HEADER);
    expect([...resources.keys()].sort()).toEqual(['brick.jpeg', 'logo.png', 'wood_grain.jpg']);
    expect(new TextDecoder().decode(resources.get('wood_grain.jpg'))).toBe('jpg-bytes');
  });

  it('still enforces the single-model-entry rule', async () => {
    const zip = await makeZip({
      'a.ifc': STEP_HEADER,
      'b.ifc': STEP_HEADER,
      'wood.jpg': 'jpg-bytes',
    });
    await expect(unwrapIfcZipWithResources(zip)).rejects.toThrow(/2 model files/);
  });

  it('checks a caller model ceiling before decompressing the model entry', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER.repeat(8), 'wood.png': 'image' });
    await expect(unwrapIfcZipWithResources(zip, 32)).rejects.toThrow(/over the .* limit/);
  });

  it('first entry wins on a basename collision', async () => {
    const zip = await makeZip({
      'model.ifc': STEP_HEADER,
      'a/wood.jpg': 'first',
      'b/wood.jpg': 'second',
    });
    const { resources } = await unwrapIfcZipWithResources(zip);
    expect(resources.size).toBe(1);
    expect(new TextDecoder().decode(resources.get('wood.jpg'))).toBe('first');
  });
});

describe('unwrapIfcZipWithResources aggregate budgets (#1781)', () => {
  it('caps the number of retained images', async () => {
    const entries: Record<string, string> = { 'model.ifc': STEP_HEADER };
    for (let i = 0; i < 300; i++) entries[`img_${String(i).padStart(3, '0')}.png`] = 'x';
    const zip = await makeZip(entries);
    const { resources } = await unwrapIfcZipWithResources(zip);
    expect(resources.size).toBe(256);
  });
});

// #4243: basename resolution is compatibility, not archive identity.
it('preserves exact IFC/image archive paths and colliding resources without byte copies', async () => {
  const zip = await makeZip({
    'nested/Model.IFC': STEP_HEADER,
    'nested/a/Wood.PNG': 'first',
    'nested/b/wood.png': 'second',
  });
  const result = await unwrapIfcZipWithResources(zip);
  expect(result.modelPath).toBe('nested/Model.IFC');
  expect([...result.originalResources.keys()]).toEqual(['nested/a/Wood.PNG', 'nested/b/wood.png']);
  expect(result.resources.get('wood.png')).toBe(result.originalResources.get('nested/a/Wood.PNG'));
  expect(new TextDecoder().decode(result.originalResources.get('nested/b/wood.png'))).toBe('second');
});

it('reports extraction omissions at the entry cap without reporting complete archives as partial (#4243)', async () => {
  const entries: Record<string, string> = { 'model.ifc': STEP_HEADER };
  for (let i = 0; i < 256; i++) entries[`image${i}.png`] = 'x';
  expect((await unwrapIfcZipWithResources(await makeZip(entries))).resourcesIncomplete).toBe(false);
  entries['omitted.png'] = 'x';
  const partial = await unwrapIfcZipWithResources(await makeZip(entries));
  expect(partial.originalResources.size).toBe(256);
  expect(partial.resourcesIncomplete).toBe(true);
  expect((await unwrapIfcZipWithResources(toArrayBuffer(STEP_HEADER))).resourcesIncomplete).toBe(false);
});

describe('entry checksums (#14998)', () => {
  const POINT = '#10=IFCCARTESIANPOINT((4.125,0.5,0.));';

  it('refuses a stored model with one flipped bit', async () => {
    const zip = await makeZip({ 'model.ifc': POINT });
    expect(new TextDecoder().decode(await unwrapIfcZip(zip))).toBe(POINT);
    await expect(unwrapIfcZip(damageStored(zip, '4.125'))).rejects.toThrow(/"model\.ifc" is damaged/);
  });

  it('never returns altered content from a damaged deflated model', async () => {
    const text = Array.from({ length: 300 }, (_, i) => `#${i + 10}=IFCCARTESIANPOINT((${i}.125,${(i * 37) % 991}.5,0.));`).join('\n');
    const zip = await makeDeflatedZip({ 'model.ifc': text });
    const { central } = centralRecordOf(new Uint8Array(zip));
    const dataStart = 30 + 'model.ifc'.length;
    let checksumRefusals = 0;
    for (let at = dataStart; at < central; at += 7) {
      const damaged = new Uint8Array(zip.slice(0));
      damaged[at] ^= 1;
      // A flip in DEFLATE padding changes nothing, so exact content is fine too.
      const outcome = await unwrapIfcZip(damaged.buffer).then(
        (model) => new TextDecoder().decode(model) === text ? 'exact' : 'altered',
        (error: Error) => error.message,
      );
      expect(outcome, `bit flipped at byte ${at}`).not.toBe('altered');
      if (/does not match its checksum/.test(outcome)) checksumRefusals++;
    }
    expect(checksumRefusals).toBeGreaterThan(0);
  });

  it('skips a damaged image, says so, and still loads the model', async () => {
    const zip = await makeZip({ 'model.ifc': STEP_HEADER, 'bad.png': 'brick texture', 'good.png': 'roof texture' });
    const result = await unwrapIfcZipWithResources(damageStored(zip, 'brick'));
    expect(new TextDecoder().decode(result.model)).toBe(STEP_HEADER);
    expect([...result.resources.keys()]).toEqual(['good.png']);
    expect(new TextDecoder().decode(result.resources.get('good.png'))).toBe('roof texture');
    expect(result.resourcesIncomplete).toBe(true);
  });

  it('computes the standard CRC-32, whole or in chunks of any length', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc32(bytes)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(crc32(bytes.subarray(cut), crc32(bytes.subarray(0, cut)))).toBe(0xcbf43926);
    }
  });
});
