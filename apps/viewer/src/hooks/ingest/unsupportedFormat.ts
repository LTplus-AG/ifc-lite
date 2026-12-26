/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileOpeningText } from '@/lib/file-opening-text';

/**
 * Map common unsupported formats to a user-facing explanation. Drop
 * handlers call this when nothing else recognises a dropped file so the
 * user sees "this is a Recap project, export to E57" instead of nothing
 * happening.
 *
 * Split out of pointCloudIngest.ts (which is at its module-size budget) —
 * this function has no dependency on the point-cloud ingest pipeline, it's
 * pure string matching shared by every "why didn't my drop do anything"
 * case, point clouds included.
 */
export function describeUnsupportedFormat(fileName: string): string | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.blend')) return fileOpeningText('unsupported.blender');
  if (lower.endsWith('.zip')) return fileOpeningText('unsupported.zip');
  if (
    lower.endsWith('.rwp') || lower.endsWith('.rwi')
    || lower.endsWith('.rwcx') || lower.endsWith('.dmt')
    || lower.endsWith('.lay') || lower.endsWith('.db1')
  ) return fileOpeningText('unsupported.recap');
  if (lower.endsWith('.skp')) return fileOpeningText('unsupported.sketchup');
  if (lower.endsWith('.fls') || lower.endsWith('.lsproj')) return fileOpeningText('unsupported.faro');
  // BCF collaboration archives aren't models — they attach comments and
  // camera viewpoints to GlobalIds in a model that must already be loaded.
  // Without this, dropping one here (a natural first try — issue #4099)
  // matched no branch above and failed silently.
  if (lower.endsWith('.bcf') || lower.endsWith('.bcfzip')) return fileOpeningText('unsupported.bcf');
  return null;
}
