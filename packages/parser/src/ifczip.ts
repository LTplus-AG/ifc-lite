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
  const { extractModel } = await import('./ifczip-extract.js');
  return extractModel(buffer, maxUncompressedBytes);
}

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
  /** At least one raster entry was omitted: over the extraction budgets, or
   *  refused for its size metadata, mismatched data or a failed allocation. */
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
  const { extractModelWithResources } = await import('./ifczip-extract.js');
  return extractModelWithResources(buffer, maxModelBytes);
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
