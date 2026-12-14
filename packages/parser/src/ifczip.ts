/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `.ifcZIP` container support (issues #1494, #1781).
 *
 * The buildingSMART IFC container format is a plain zip archive wrapping a
 * single `.ifc`/`.ifcxml` model file, optionally alongside referenced
 * resources. `unwrapIfcZip` unwraps just the model so the rest of the
 * pipeline (parseAuto, detectFormat, the various loaders) sees ordinary
 * model bytes and never has to know zip existed;
 * `unwrapIfcZipWithResources` additionally surfaces sibling raster images —
 * the files `IfcImageTexture.URLReference` points at (#1781) — so the viewer
 * can resolve textures without re-opening the archive.
 */

import type JSZip from 'jszip';
import { validateZipStructure } from './zip-structure.js';

/** Little-endian `PK\x03\x04` — the local-file-header signature every
 *  standard zip archive starts with (including .ifcZIP/.bcfzip/.docx/...). */
const ZIP_MAGIC = 0x04034b50;

/** True if `buffer` starts with the zip local-file-header signature. */
export function isZipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  return new DataView(buffer).getUint32(0, true) === ZIP_MAGIC;
}

/**
 * `isZipBuffer` for a `Uint8Array` view — reads the magic bytes directly off
 * the view without materializing an ArrayBuffer, so the common non-zip load
 * pays no allocation at all (see `unwrapIfcZipView`).
 */
function isZipView(view: Uint8Array): boolean {
  return (
    view.byteLength >= 4 &&
    view[0] === 0x50 && // 'P'
    view[1] === 0x4b && // 'K'
    view[2] === 0x03 &&
    view[3] === 0x04
  );
}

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

/**
 * Ceiling on the DECOMPRESSED size of the extracted model entry (4 GiB).
 * Generous enough for any real IFC file this project handles (the desktop
 * native fast path already targets 500 MB+ source files), but bounds a
 * maliciously crafted archive that declares a tiny compressed size and a
 * huge uncompressed one (a zip bomb) from exhausting memory — `unwrapIfcZip`
 * runs unconditionally on every CLI/MCP/viewer load, including
 * server-adjacent (MCP) processes. Callers with an admission policy pass a
 * narrower limit through `unwrapIfcZipWithResources`.
 */
const MAX_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024;

/** DEFLATE cannot expand input by more than about 1032:1 (STORE is 1:1), so a
 *  declared size beyond that is forged and must not size the output buffer. */
const MAX_DEFLATE_RATIO = 1032;
const DEFLATE_RATIO_SLACK_BYTES = 1024;
/** JSZip compression identifiers (the ZIP method field as a 2-byte string). */
const STORE_MAGIC = '\x00\x00';
const DEFLATE_MAGIC = '\x08\x00';

/**
 * If `buffer` is a zip container, unwrap it and return the bytes of the
 * single `.ifc`/`.ifcxml` entry inside. Returns `buffer` UNCHANGED when it's
 * not a zip (cheap magic-byte check, no-op for every ordinary IFC/IFCX/GLB
 * file) — so callers can call this unconditionally on every load.
 *
 * Throws if the archive contains zero or more than one candidate model
 * entry — silently picking one would risk loading the wrong model — or if
 * the entry's declared uncompressed size exceeds a sane ceiling (zip-bomb
 * guard, checked from the central-directory metadata, before decompressing).
 * Referenced resources (textures, documents) inside the container are not
 * extracted; only the model entry's bytes are returned.
 */
export async function unwrapIfcZip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  return unwrapIfcZipWithLimit(buffer, MAX_UNCOMPRESSED_BYTES);
}

/**
 * `unwrapIfcZip` with an explicit uncompressed-size ceiling. Split out so
 * tests can exercise the zip-bomb guard with a small limit instead of
 * needing a multi-gigabyte fixture — not part of the public API, import
 * directly from `./ifczip.js`.
 */
export async function unwrapIfcZipWithLimit(
  buffer: ArrayBuffer,
  maxUncompressedBytes: number,
): Promise<ArrayBuffer> {
  if (!isZipBuffer(buffer)) return buffer;
  const { entry } = await openZipModelEntry(buffer, maxUncompressedBytes);
  const bytes = await extractEntryWithLimit(entry, maxUncompressedBytes);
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

/** Result of `unwrapIfcZipWithResources`. */
export interface IfcZipContents {
  /** The single model entry's bytes (or the input unchanged for non-zip). */
  model: ArrayBuffer;
  /**
   * Sibling raster images keyed by LOWERCASED basename (path and case are
   * stripped so `Textures/Wood.JPG` resolves a `wood.jpg` reference and vice
   * versa). Empty for non-zip input and archives without images.
   */
  resources: Map<string, Uint8Array>;
  /** Original archive paths, sharing the same bytes as basename aliases. */
  originalResources: Map<string, Uint8Array>;
  /** Preserve this entry path when exporting relative texture references. */
  modelPath?: string;
  /** At least one raster entry was omitted by extraction budgets. */
  resourcesIncomplete: boolean;
}

/**
 * `unwrapIfcZip` variant that ALSO extracts sibling raster images (#1781) —
 * the packaging convention for textured IFC (`IfcImageTexture.URLReference`
 * is a relative filename, the image ships next to the `.ifc` inside the
 * `.ifcZIP`). Non-zip input returns unchanged bytes and an empty map, so
 * callers can invoke this unconditionally like `unwrapIfcZip`.
 */
export async function unwrapIfcZipWithResources(
  buffer: ArrayBuffer,
  maxModelBytes: number = MAX_UNCOMPRESSED_BYTES,
): Promise<IfcZipContents> {
  if (!isZipBuffer(buffer)) return { model: buffer, resources: new Map(), originalResources: new Map(), resourcesIncomplete: false };
  const { zip, entry } = await openZipModelEntry(buffer, maxModelBytes);
  const modelBytes = await extractEntryWithLimit(entry, maxModelBytes);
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
    const limit = Math.min(MAX_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES - totalImageBytes);
    let bytes: Uint8Array;
    try {
      bytes = await extractEntryWithLimit(res, limit);
    } catch (error) {
      if (!(error instanceof ZipEntryLimitError)) throw error;
      resourcesIncomplete = true;
      // Charge a failed attempt's inflated bytes too, so many entries sharing
      // one forged stream cannot multiply decompression work.
      const attempted = declaredUncompressedSize(res);
      if (attempted !== undefined && attempted <= limit && attempted <= (maxProducibleSize(res) ?? -1)) {
        totalImageBytes += attempted;
      }
      continue;
    }
    // Output is exactly the declared size, already capped by `limit`.
    totalImageBytes += bytes.byteLength;
    originalResources.set(res.name, bytes);
    // Preserve basename first-wins compatibility, retaining every original.
    if (!resources.has(basename)) resources.set(basename, bytes);
  }

  return { model, resources, originalResources, modelPath: entry.name, resourcesIncomplete };
}

class ZipEntryLimitError extends Error {}

interface ZipUint8Stream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipUint8Stream;
  on(event: 'error', callback: (error: Error) => void): ZipUint8Stream;
  on(event: 'end', callback: () => void): ZipUint8Stream;
  pause(): ZipUint8Stream;
  resume(): ZipUint8Stream;
}

/** Inflate directly into one metadata-sized buffer. Falsified metadata can
 * only make extraction fail; it cannot grow the allocation or retain chunks. */
function extractEntryWithLimit(entry: JSZip.JSZipObject, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const fail = (detail: string) =>
    new ZipEntryLimitError(`This .ifcZIP archive's extracted entry "${entry.name}" ${detail}.`);
  const declaredSize = declaredUncompressedSize(entry);
  if (declaredSize === undefined) return Promise.reject(fail('has no trustworthy uncompressed size'));
  if (declaredSize > limit) {
    return Promise.reject(fail(`exceeds the ${(limit / (1024 * 1024)).toFixed(0)} MiB limit`));
  }
  const producible = maxProducibleSize(entry);
  if (producible === undefined || declaredSize > producible) {
    return Promise.reject(fail('declares an uncompressed size its compressed data cannot produce'));
  }

  return new Promise((resolve, reject) => {
    const output = new Uint8Array(declaredSize);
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
        reject(fail('exceeds its declared uncompressed size'));
        return;
      }
      output.set(chunk, offset);
      offset = next;
    });
    stream.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      // JSZip's own length probe fires here before our 'end' check; classify
      // it with the other forged/corrupt-entry refusals.
      reject(Object.assign(fail('could not be inflated'), { cause: error }));
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      if (offset !== output.byteLength) {
        reject(fail(`is ${offset} bytes, not its declared ${output.byteLength} bytes`));
        return;
      }
      resolve(output);
    });
    stream.resume();
  });
}

/** JSZip's internal per-entry metadata (`CompressedObject`); not declared in
 * its public types, so every field is validated before use. */
function zipEntryData(entry: JSZip.JSZipObject): {
  compressedSize?: number;
  uncompressedSize?: number;
  compression?: { magic?: string };
} | undefined {
  const data = (entry as unknown as { _data?: unknown })._data;
  if (typeof data !== 'object' || data === null) return undefined;
  // JSZip drops the metadata of a zero-length entry and keeps its (empty)
  // content as a promise. Sizing it as 0 is safe: any streamed byte would
  // overrun the empty output and be refused.
  if (typeof (data as { then?: unknown }).then === 'function') {
    return { compressedSize: 0, uncompressedSize: 0, compression: { magic: STORE_MAGIC } };
  }
  return data;
}

function asSize(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Central-directory uncompressed size, only when it is a usable allocation bound. */
function declaredUncompressedSize(entry: JSZip.JSZipObject): number | undefined {
  return asSize(zipEntryData(entry)?.uncompressedSize);
}

/** Largest output the entry's compressed bytes can produce: STORE is 1:1,
 * DEFLATE is capped by its maximum ratio, anything else is unknown. */
function maxProducibleSize(entry: JSZip.JSZipObject): number | undefined {
  const data = zipEntryData(entry);
  const compressed = asSize(data?.compressedSize);
  if (compressed === undefined) return undefined;
  switch (data?.compression?.magic) {
    case STORE_MAGIC: return compressed;
    case DEFLATE_MAGIC: return compressed * MAX_DEFLATE_RATIO + DEFLATE_RATIO_SLACK_BYTES;
    default: return undefined;
  }
}

/** Open the archive, locate the SINGLE model entry, and run the zip-bomb
 *  guard. Shared by `unwrapIfcZipWithLimit` / `unwrapIfcZipWithResources`. */
async function openZipModelEntry(
  buffer: ArrayBuffer,
  maxUncompressedBytes: number,
): Promise<{ zip: JSZip; entry: JSZip.JSZipObject }> {
  if (!Number.isSafeInteger(maxUncompressedBytes) || maxUncompressedBytes < 0) {
    throw new RangeError('The .ifcZIP extraction limit must be a non-negative safe integer.');
  }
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
  if (uncompressedSize !== undefined && uncompressedSize > maxUncompressedBytes) {
    throw new Error(
      `This .ifcZIP archive's model entry "${entry.name}" declares an uncompressed ` +
      `size of ${(uncompressedSize / (1024 * 1024 * 1024)).toFixed(1)} GiB, over the ` +
      `${(maxUncompressedBytes / (1024 * 1024 * 1024)).toFixed(1)} GiB limit — refusing to decompress.`,
    );
  }

  return { zip, entry };
}

/**
 * `unwrapIfcZip` for a Node `Buffer`/`Uint8Array` view (CLI/MCP loaders):
 * handles the ArrayBuffer-slice dance for a view that may not span its whole
 * backing buffer, so callers just wrap the result in `Buffer.from(...)`.
 */
export async function unwrapIfcZipView(view: Uint8Array): Promise<ArrayBuffer> {
  // Cheap magic-byte check on the view FIRST — the common case is an ordinary
  // non-zip IFC/IFCX/GLB file, and copying the whole (possibly multi-GB)
  // backing buffer just to hand it back unchanged is a wasted full-file
  // allocation on every CLI/MCP load.
  if (!isZipView(view)) {
    // Not a zip: return an ArrayBuffer spanning exactly the view. When the
    // view already covers its whole backing buffer (Node's dedicated
    // allocation for any file over ~4 KB — i.e. every real IFC), hand it back
    // with no copy; only the rare sub-range view needs a slice.
    if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) {
      return view.buffer as ArrayBuffer;
    }
    return view.buffer.slice(
      view.byteOffset,
      view.byteOffset + view.byteLength,
    ) as ArrayBuffer;
  }

  // It's a zip container — materialize the exact bytes and let unwrapIfcZip
  // open the archive.
  const arrayBuffer = view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength,
  ) as ArrayBuffer;
  return unwrapIfcZip(arrayBuffer);
}
