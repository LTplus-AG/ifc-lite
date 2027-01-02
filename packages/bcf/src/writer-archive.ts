/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The .bcfzip container the writer fills (#3612).
 *
 * The archive is built with fflate rather than JSZip. JSZip's ZipFileWorker
 * hardcodes "version needed to extract" to 1.0 (0x000A) in every local and
 * central directory header, whatever the compression method, and has no
 * option to change it. Every entry here is DEFLATE (method 8), which the ZIP
 * APPNOTE (6.3.3, section 4.4.3) says needs 2.0, so JSZip's archives were out
 * of spec. fflate writes 2.0 (0x0014) in both headers.
 *
 * Only flat paths such as `<guid>/markup.bcf` are added, so fflate writes file
 * entries only and never a `<guid>/` directory entry (the BCF spec describes
 * only files).
 */

import { strToU8, zipSync } from 'fflate';

export class BcfArchive {
  // A Map keeps insertion order. fflate takes a plain object, and every key
  // here contains '.' or '/', so none is an integer-like key that an object
  // would reorder.
  private readonly entries = new Map<string, Uint8Array>();
  private byteLength = 0;

  /** Add (or replace) a file entry. Strings are encoded as UTF-8. */
  file(path: string, content: string | Uint8Array): void {
    const data = typeof content === 'string' ? strToU8(content) : content;
    const prev = this.entries.get(path);
    if (prev) this.byteLength -= prev.byteLength;
    this.entries.set(path, data);
    this.byteLength += data.byteLength;
  }

  get entryCount(): number { return this.entries.size; }
  get totalBytes(): number { return this.byteLength; }

  /**
   * Pack every entry with DEFLATE (level 6) into a .bcfzip Blob.
   *
   * zipSync, not fflate's async `zip`: the async form starts one worker per
   * entry over 160 kB with no cap (a clash export can have hundreds of
   * snapshots), and in the browser it waits forever if a strict CSP blocks
   * its blob: worker. The sync pass costs about what JSZip did (about 0.5 s
   * for 50 MB of incompressible snapshots) but does not yield while it runs.
   */
  toBlob(): Blob {
    return new Blob([zipSync(Object.fromEntries(this.entries), { level: 6 })], { type: 'application/zip' });
  }
}

/** FNV-1a 32-bit hash, hex-encoded; disambiguates sanitized folder names. */
function shortGuidHash(guid: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < guid.length; i++) {
    h ^= guid.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Sanitize an arbitrary GUID for use as a zip path component (zip-slip guard).
 *
 * Shared by both the topic-folder name and the viewpoint file base name: a
 * viewpoint GUID is parsed just as unvalidated from untrusted markup XML on
 * read (reader.ts `parseViewpointContent`) as a topic GUID is, so it carries
 * the same path-traversal hazard (`../../evil` as a topic GUID would write
 * outside the archive root). Restrict the name to safe filename characters and
 * collapse any dot-run so it can never traverse. `fallback` is used when
 * sanitization strips the name to nothing. The real GUID is still written
 * verbatim as the markup `<Topic Guid>`/`<Viewpoint Guid>` attribute, which is
 * what readers key off.
 *
 * Sanitization is lossy, so two distinct GUIDs can map to one name, which
 * would silently overwrite an entry. Any name that sanitization changed gets
 * a hash of the original GUID appended, and `usedNames` catches the
 * remaining collisions with a counter suffix. Callers MUST sanitize each
 * GUID exactly once and reuse the result everywhere that GUID's entry is
 * named (markup references and the zip entry itself) -- calling this twice
 * for the same GUID against a `usedNames` set that already contains the
 * first result produces a second, different name. `reserved` holds lower-cased
 * names that are taken in any spelling.
 */
export function sanitizeZipComponent(
  raw: string, usedNames: Set<string>, fallback: string, reserved?: ReadonlySet<string>,
): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.\.+/g, '_');
  const base = cleaned === raw && cleaned.length > 0
    ? cleaned
    : `${cleaned.length > 0 ? cleaned : fallback}-${shortGuidHash(raw)}`;
  let candidate = base;
  for (let n = 2; usedNames.has(candidate) || reserved?.has(candidate.toLowerCase()); n++) {
    candidate = `${base}-${n}`;
  }
  usedNames.add(candidate);
  return candidate;
}
