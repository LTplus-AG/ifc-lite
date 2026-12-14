/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `.ifcZIP` extraction, loaded on demand by `./ifczip.js` only when the input
 * is a zip, so the archive preflight and bounded inflation stay out of the
 * eager bundle of every app that imports the parser.
 */

import type JSZip from 'jszip';
import type { IfcZipContents } from './ifczip.js';
import { declaredUncompressedSize, maxProducibleSize, validateZipStructure } from './zip-structure.js';

/** Case-insensitive match for a model file entry inside the archive. */
const MODEL_ENTRY_RE = /\.(ifc|ifcxml)$/i;

/**
 * Archive entries that look like models but are metadata, not content.
 *
 * Compressing a file in macOS Finder adds an AppleDouble sidecar for each
 * entry: `__MACOSX/._<name>`, carrying resource forks and extended attributes.
 * It keeps the original extension, so `__MACOSX/._model.ifc` matched
 * {@link MODEL_ENTRY_RE} and every Mac-made .ifczip was rejected as containing
 * two models — the error this fixes, reported from production.
 *
 * The test is the BASENAME, not the directory. `._` is what makes a file a
 * sidecar; `__MACOSX/` is merely where macOS happens to put them, and matching
 * on it is both redundant (every entry inside is already `._`-prefixed) and
 * WRONG for a user whose archive genuinely contains a folder of that name — it
 * would drop a real model.
 *
 * The basename form also covers the sidecar left beside its original by an
 * unzip/rezip round trip that flattens the `__MACOSX/` directory away.
 */
const APPLE_DOUBLE_RE = /(^|\/)\._[^/]*$/;

/** Whether an archive entry is a real model rather than a macOS sidecar. */
function isModelEntry(name: string): boolean {
  return MODEL_ENTRY_RE.test(name) && !APPLE_DOUBLE_RE.test(name);
}

/** Largest entry JSZip can extract (its size field is read as signed int32). */
const MAX_JSZIP_ENTRY_BYTES = 0x7fffffff;

/** Extract the single model entry's bytes. */
export async function extractModel(buffer: ArrayBuffer, maxUncompressedBytes: number): Promise<ArrayBuffer> {
  const { entry, limit } = await openZipModelEntry(buffer, maxUncompressedBytes);
  const bytes = await extractEntryWithLimit(entry, limit);
  return bytes.buffer as ArrayBuffer;
}

/** Sibling raster-image entries `IfcImageTexture.URLReference` can point at. */
const IMAGE_ENTRY_RE = /\.(png|jpe?g)$/i;

/**
 * Ceiling on ONE decompressed sibling image (256 MiB — a 16384² RGBA PNG is
 * ~1 GiB decoded but well under this encoded; real texture JPEGs are a few
 * MB). An oversized entry is SKIPPED, not fatal: the model must still load,
 * it just renders that texture with its style colour.
 */
const MAX_IMAGE_BYTES = 256 * 1024 * 1024;

/**
 * Aggregate ceilings across ALL retained sibling images (512 MiB / 256
 * entries): a hostile archive stuffed with thousands of per-entry-legal
 * images must not exhaust memory through sheer count. Once either budget is
 * spent, further images are skipped (model load unaffected). Real textured
 * exports ship a handful of images.
 */
const MAX_TOTAL_IMAGE_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_ENTRIES = 256;

/** Extract the model entry and its sibling raster images. */
export async function extractModelWithResources(
  buffer: ArrayBuffer,
  maxModelBytes: number,
): Promise<IfcZipContents> {
  const { zip, entry, limit } = await openZipModelEntry(buffer, maxModelBytes);
  const modelBytes = await extractEntryWithLimit(entry, limit);
  const model = modelBytes.buffer as ArrayBuffer;

  const resources = new Map<string, Uint8Array>();
  const originalResources = new Map<string, Uint8Array>();
  let totalImageBytes = 0;
  let resourcesIncomplete = false;
  for (const res of Object.values(zip.files)) {
    if (res.dir || !IMAGE_ENTRY_RE.test(res.name)) continue;
    if (originalResources.size >= MAX_IMAGE_ENTRIES) { resourcesIncomplete = true; break; }
    const basename = res.name.split('/').pop()?.toLowerCase();
    if (!basename) continue;
    const remaining = MAX_TOTAL_IMAGE_BYTES - totalImageBytes;
    if (remaining <= 0) { resourcesIncomplete = true; break; }
    const imageLimit = Math.min(MAX_IMAGE_BYTES, remaining);
    let bytes: Uint8Array;
    try {
      bytes = await extractEntryWithLimit(res, imageLimit);
    } catch (error) {
      if (!(error instanceof ZipEntryLimitError)) throw error;
      resourcesIncomplete = true;
      // Charge the memory a failed attempt allocated or inflated, so many
      // forged entries cannot multiply that work past the aggregate budget.
      totalImageBytes += error.spentBytes;
      continue;
    }
    // Output is exactly the declared size, already capped by `imageLimit`.
    totalImageBytes += bytes.byteLength;
    originalResources.set(res.name, bytes);
    // Preserve basename first-wins compatibility, retaining every original.
    if (!resources.has(basename)) resources.set(basename, bytes);
  }

  return { model, resources, originalResources, modelPath: entry.name, resourcesIncomplete };
}

/** A refused entry. `spentBytes` is the output memory already allocated or
 *  inflated for it (0 when refused from metadata alone). */
class ZipEntryLimitError extends Error {
  constructor(message: string, readonly spentBytes = 0) {
    super(message);
  }
}

interface ZipUint8Stream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipUint8Stream;
  on(event: 'error', callback: (error: Error) => void): ZipUint8Stream;
  on(event: 'end', callback: () => void): ZipUint8Stream;
  pause(): ZipUint8Stream;
  resume(): ZipUint8Stream;
}

/** Inflate directly into one buffer of the declared size. That size is capped
 * by the caller limit and by what the compressed bytes can produce, so forged
 * metadata can make extraction fail but cannot grow or duplicate the buffer. */
function extractEntryWithLimit(entry: JSZip.JSZipObject, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const fail = (detail: string, spentBytes = 0) =>
    new ZipEntryLimitError(`This .ifcZIP archive's extracted entry "${entry.name}" ${detail}.`, spentBytes);
  // No entry name: names are file data and must not steer the viewer's
  // classification of this unclassified failure.
  const unreadable = () => new ZipEntryLimitError('This .ifcZIP archive entry has unreadable size metadata.');
  const declaredSize = declaredUncompressedSize(entry);
  if (declaredSize === undefined) return Promise.reject(unreadable());
  if (declaredSize > limit) {
    return Promise.reject(fail(`exceeds the ${(limit / (1024 * 1024)).toFixed(0)} MiB limit`));
  }
  // JSZip checks the inflated length against its signed 32-bit size field, so
  // it cannot finish an entry of 2 GiB or more; refuse before allocating.
  if (declaredSize > MAX_JSZIP_ENTRY_BYTES) {
    return Promise.reject(fail('is 2 GiB or larger, beyond what the ZIP reader can extract'));
  }
  const producible = maxProducibleSize(entry);
  if (producible === undefined) return Promise.reject(unreadable());
  if (declaredSize > producible) {
    return Promise.reject(fail('declares an uncompressed size its compressed data cannot produce'));
  }

  let output: Uint8Array<ArrayBuffer>;
  try {
    output = new Uint8Array(declaredSize);
  } catch (cause) {
    // Engines differ in what they throw for a failed allocation. No entry
    // name here: names are file data and must not steer the viewer's
    // out-of-memory classification.
    return Promise.reject(Object.assign(
      new ZipEntryLimitError('This .ifcZIP archive entry could not be extracted: array buffer allocation failed.'),
      { cause },
    ));
  }

  return new Promise((resolve, reject) => {
    let offset = 0;
    let settled = false;
    // `internalStream` is JSZip's browser streaming API but is omitted from
    // the package's public TypeScript declaration.
    const stream = (entry as unknown as {
      internalStream(type: 'uint8array'): ZipUint8Stream;
    }).internalStream('uint8array');
    stream.on('data', (chunk: Uint8Array) => {
      if (settled) return;
      const next = offset + chunk.byteLength;
      if (next > output.byteLength) {
        settled = true;
        stream.pause();
        reject(fail('exceeds its declared uncompressed size', output.byteLength));
        return;
      }
      output.set(chunk, offset);
      offset = next;
    });
    stream.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      // JSZip's own length probe reports a short entry here, before our 'end'
      // check; refuse that like other forged sizes and rethrow anything else.
      reject(/uncompressed data size mismatch/.test(error.message)
        ? fail('is shorter than its declared uncompressed size', output.byteLength)
        : error);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      if (offset !== output.byteLength) {
        reject(fail(`is ${offset} bytes, not its declared ${output.byteLength} bytes`, output.byteLength));
        return;
      }
      resolve(output);
    });
    stream.resume();
  });
}

/** Open the archive, locate the SINGLE model entry, and run the zip-bomb
 *  guard. Shared by `unwrapIfcZipWithLimit` / `unwrapIfcZipWithResources`. */
async function openZipModelEntry(
  buffer: ArrayBuffer,
  maxUncompressedBytes: number,
): Promise<{ zip: JSZip; entry: JSZip.JSZipObject; limit: number }> {
  if (typeof maxUncompressedBytes !== 'number' || Number.isNaN(maxUncompressedBytes) || maxUncompressedBytes < 0) {
    throw new RangeError('The .ifcZIP extraction limit must be a non-negative number.');
  }
  // Not clamped to the default: `asSize` and `readUint64` in zip-structure.ts
  // keep every declared size at or below 0xFFFFFFFF, so `Infinity` safely
  // means "no caller limit". Relax those checks and this needs a clamp.
  const limit = maxUncompressedBytes;
  validateZipStructure(buffer);
  // Wrap in a Uint8Array rather than passing `buffer` directly: some callers
  // (the browser streaming path) hand us a SharedArrayBuffer-backed view for
  // large files, which JSZip doesn't declare support for but a Uint8Array
  // over it reads identically to one over a plain ArrayBuffer.
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(new Uint8Array(buffer));
  const candidates = Object.values(zip.files).filter(
    (entry) => !entry.dir && isModelEntry(entry.name),
  );

  if (candidates.length === 0) {
    throw new Error(
      'This .ifcZIP archive contains no .ifc/.ifcxml entry — nothing to parse.',
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `This .ifcZIP archive contains ${candidates.length} model files ` +
      `(${candidates.map((c) => c.name).join(', ')}) — expected exactly one.`,
    );
  }

  const entry = candidates[0];
  // Zip-bomb guard from the central-directory metadata, before decompressing.
  const uncompressedSize = declaredUncompressedSize(entry);
  if (uncompressedSize !== undefined && uncompressedSize > limit) {
    throw new Error(
      `This .ifcZIP archive's model entry "${entry.name}" declares an uncompressed ` +
      `size of ${(uncompressedSize / (1024 * 1024 * 1024)).toFixed(1)} GiB, over the ` +
      `${(limit / (1024 * 1024 * 1024)).toFixed(1)} GiB limit — refusing to decompress.`,
    );
  }

  return { zip, entry, limit };
}
