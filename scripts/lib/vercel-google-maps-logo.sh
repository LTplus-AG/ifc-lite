#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

# Fetch and verify Google's official outlined Google Maps attribution logo for
# Vercel viewer builds when VITE_GOOGLE_MAPS_KEY is configured (#14678).
#
# Kept as a sourceable helper (like vercel-sourcemaps.sh and vercel-node-heap.sh):
# - Never prints or forwards VITE_GOOGLE_MAPS_KEY to the fetch subprocess.
# - Verifies the downloaded archive against a hardcoded SHA-256 checksum.
# - Extracts ONLY GoogleMaps_Logo_WithDarkOutline.svg, unchanged, via a same-dir
#   temp file + atomic rename so no half-written file can ever exist.
# - On any download, timeout, or checksum error, warns and returns non-zero while
#   leaving any pre-existing file untouched so the caller continues with the text
#   fallback ("Google Maps").

GOOGLE_MAPS_LOGO_DEST="apps/viewer/public/assets/google-maps-logo-outlined.svg"
GOOGLE_MAPS_LOGO_DEFAULT_URL="https://developers.google.com/static/maps/documentation/images/Google_Maps_Attribution_Assets.zip"
GOOGLE_MAPS_LOGO_DEFAULT_SHA256="899e2ada2969330debb94adf6ec44290ee528fcec55ac18683485259e1bf82e8"
GOOGLE_MAPS_LOGO_ARCHIVE_ENTRY="Google_Maps_Attribution_Assets/GoogleMaps_Logo_WithDarkOutline/GoogleMaps_Logo_WithDarkOutline.svg"

fetch_vercel_google_maps_logo() {
  local dest="${1:-$GOOGLE_MAPS_LOGO_DEST}"
  env -u VITE_GOOGLE_MAPS_KEY node - \
    "${GOOGLE_MAPS_LOGO_ARCHIVE_URL:-$GOOGLE_MAPS_LOGO_DEFAULT_URL}" \
    "${GOOGLE_MAPS_LOGO_ARCHIVE_SHA256:-$GOOGLE_MAPS_LOGO_DEFAULT_SHA256}" \
    "$GOOGLE_MAPS_LOGO_ARCHIVE_ENTRY" \
    "$dest" \
    "${GOOGLE_MAPS_LOGO_TIMEOUT_MS:-15000}" <<'NODE'
const { createHash, randomBytes } = require('node:crypto');
const { mkdirSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const zlib = require('node:zlib');

const [url, expectedSha256, targetEntry, destPath, timeoutArg] = process.argv.slice(2);
const timeoutMs = Number(timeoutArg) > 0 ? Number(timeoutArg) : 15000;

function extractZipEntry(buf, entryName) {
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('invalid ZIP archive (missing end of central directory)');
  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new Error('invalid ZIP central directory bounds');

  let pos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('corrupt ZIP central directory entry');
    }
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;
    if (name !== entryName) continue;

    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
      throw new Error('corrupt ZIP local file header');
    }
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw new Error('truncated ZIP entry data');
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    let raw;
    if (method === 0) raw = compressed;
    else if (method === 8) raw = zlib.inflateRawSync(compressed);
    else throw new Error(`unsupported ZIP compression method ${method}`);
    if (raw.length === 0 || raw.length !== uncompSize) throw new Error('extracted SVG size mismatch');
    if (typeof zlib.crc32 === 'function' && (zlib.crc32(raw) >>> 0) !== expectedCrc) {
      throw new Error('extracted SVG CRC-32 mismatch');
    }
    return raw;
  }
  throw new Error(`archive missing ${entryName}`);
}

(async () => {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const archive = Buffer.from(await res.arrayBuffer());
  const actualSha256 = createHash('sha256').update(archive).digest('hex');
  if (actualSha256 !== expectedSha256.toLowerCase()) {
    throw new Error(`checksum mismatch (expected ${expectedSha256.toLowerCase()}, got ${actualSha256})`);
  }
  const svg = extractZipEntry(archive, targetEntry);
  const destDir = dirname(destPath);
  mkdirSync(destDir, { recursive: true });
  const tmpPath = join(destDir, `.google-maps-logo-outlined.svg.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmpPath, svg, { mode: 0o644 });
    renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // swallow-ok: best-effort cleanup of temp logo file
    }
    throw err;
  }
})().catch((err) => {
  const cause = err && typeof err === 'object' && 'cause' in err ? err.cause : null;
  const detail = (cause && (cause.code || cause.message)) || (err && err.message) || String(err);
  console.error(`⚠️  Google Maps attribution logo unavailable (${detail}) — continuing with text fallback`);
  process.exit(1);
});
NODE
}
