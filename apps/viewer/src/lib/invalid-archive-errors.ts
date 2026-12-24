/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const ARCHIVE_PREFIX = /^This (?:\.ifcZIP|\[model\]|\[file\]) archive/;

/** The refusal of an entry whose bytes fail their checksum (#14998). The file
 *  is a bad copy, so its guidance differs from the other refusals. */
export function isDamagedArchiveError(message: string): boolean {
  return ARCHIVE_PREFIX.test(message.trim()) &&
    /^This archive's extracted entry "[\s\S]*" is damaged: its content does not match its checksum\. Copy or download the file again\.$/
      .test(message.trim().replace(ARCHIVE_PREFIX, 'This archive'));
}

/**
 * Only the parser's archive-content refusals belong here. Both anchors
 * matter: analytics downgrades this family, so quoting a refusal inside an
 * unrelated failure must not hide a bug. Entry names are arbitrary file data;
 * never classify on them. Accept the redacted archive token too, so stored
 * analytics messages retain their classification after filename scrubbing.
 */
export function isInvalidArchiveError(message: string): boolean {
  if (isDamagedArchiveError(message)) return true;
  if (!ARCHIVE_PREFIX.test(message.trim())) return false;
  const body = message.trim().replace(ARCHIVE_PREFIX, 'This archive');
  return (
    /^This archive contains no \.ifc\/\.ifcxml entry — nothing to parse\.$/.test(body) ||
    /^This archive contains (?:[2-9]\d*|1\d+) model files \([\s\S]*\) — expected exactly one\.$/.test(body) ||
    /^This archive's model entry "[\s\S]*" declares an uncompressed size of \d+\.\d GiB, over the \d+\.\d GiB limit — refusing to decompress\.$/.test(body) ||
    /^This archive's extracted entry "[\s\S]*" exceeds the \d+ MiB limit\.$/.test(body) ||
    /^This archive's extracted entry "[\s\S]*" (?:declares an uncompressed size its compressed data cannot produce|exceeds its declared uncompressed size|is \d+ bytes, not its declared \d+ bytes|is shorter than its declared uncompressed size|is 2 GiB or larger, beyond what the ZIP reader can extract)\.$/.test(body) ||
    // Size/format policy refusals only. A damaged directory or unreadable
    // entry metadata (possibly a JSZip change) keeps its own unclassified
    // failure; entry data that disagrees with its declared size, forged or
    // corrupt, is refused above like the other size checks.
    /^This archive has an invalid ZIP structure: (?:the central directory contains more than \d+ entries|the central directory exceeds the 16 MiB limit|the central directory extra fields exceed the 1 MiB limit|the central directory starts beyond the 2 GiB the reader can address|a local file header lies beyond the 2 GiB the reader can address|the ZIP64 end-of-directory record lies beyond the 2 GiB the reader can address|the local file names exceed the 16 MiB limit|ZIP64 values of 4 GiB or more are unsupported|ZIP64 extensible data is unsupported|multi-volume ZIP files are unsupported)\.$/.test(body)
  );
}
