/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF topic viewpoint and snapshot loading from `.bcfzip` archives.
 */

import type JSZip from 'jszip';
import { BCFResourceLimitError } from './archive-errors.js';
import type { BCFViewpoint } from './types.js';
import { parseViewpointContent } from './reader-viewpoint-content.js';
import type { ReportWarning } from './reader-warning.js';
import { readEntryCapped, type ExpansionBudget, type SliceYielder } from './reader-limits.js';
import { extractAttr } from './reader-markup.js';

/**
 * Parse viewpoints from the BCF archive
 */
export async function parseViewpoints(
  zip: JSZip,
  topicFolder: string,
  markupContent: string,
  budget: ExpansionBudget,
  versionId: '2.1' | '3.0',
  warn: ReportWarning,
  viewpointFiles: readonly string[],
  yielder?: SliceYielder,
): Promise<BCFViewpoint[]> {
  const viewpoints: BCFViewpoint[] = [];

  // Parse viewpoint references from markup.bcf to get snapshot filenames.
  // The markup element is plural -- <Viewpoints Guid="xxx"><Viewpoint>file.bcfv</Viewpoint>
  // <Snapshot>file.png</Snapshot></Viewpoints> -- per the BCF 2.1/3.0 schema (see
  // writer.ts writeMarkupFile) and buildingSMART's own reference fixtures. A prior
  // version of this regex looked for singular <Viewpoint Guid="..."> instead, which is
  // the tag Comment elements use to reference a viewpoint (see parseComments below) --
  // it can never match the top-level markup element, so this map was always empty and
  // every snapshot resolution silently fell through to the filename-guessing fallback.
  // On a real-world file whose viewpoint/snapshot filenames don't follow the
  // buildingSMART naming convention, that fallback fails to find the snapshot at all
  // even though markup.bcf names it explicitly.
  const viewpointInfoMap = new Map<string, { viewpointFile?: string; snapshotFile?: string }>();

  // Match full viewpoint elements with both viewpoint and snapshot references.
  // Attributes are captured generically and pulled out with extractAttr so a
  // Guid that isn't the tag's first attribute still matches (see extractAttr).
  const viewpointElementRegex = /<Viewpoints\b([^>]*)>([\s\S]*?)<\/Viewpoints>/g;
  for (const match of markupContent.matchAll(viewpointElementRegex)) {
    const guid = extractAttr(match[1], 'Guid');
    if (!guid) continue;
    const content = match[2];

    const viewpointFileMatch = content.match(/<Viewpoint>([^<]+)<\/Viewpoint>/);
    const snapshotFileMatch = content.match(/<Snapshot>([^<]+)<\/Snapshot>/);

    viewpointInfoMap.set(guid, {
      viewpointFile: viewpointFileMatch?.[1],
      snapshotFile: snapshotFileMatch?.[1],
    });
  }

  // BCF 3.0 nests viewpoint entries inside <Topic>, wrapped in a plural
  // <Viewpoints> container that (unlike 2.1's) carries no Guid itself; each
  // entry is a singular <ViewPoint Guid="..."> -- capital P, distinct from
  // the lowercase-p <Viewpoint Guid="..."/> a Comment uses to reference a
  // viewpoint -- per buildingSMART/BCF-XML markup.xsd (release_3_0, Topic's
  // Viewpoints element wraps `ViewPoint` entries) and confirmed against the
  // buildingSMART/BCF-XML Test Cases/v3.0/Visualization/Perspective camera
  // fixture, whose markup.bcf reads
  // `<Viewpoints><ViewPoint Guid="f99eb1ed-...">`. The plural-with-Guid regex
  // above can never match this shape (the wrapper has no Guid attribute), so
  // without this pass every 3.0 file's markup-declared snapshot filename was
  // silently dropped and resolution fell through to guessing our own
  // Snapshot_<guid> naming convention -- which a third-party 3.0 file has no
  // reason to follow.
  const viewPointElementRegex = /<ViewPoint\b([^>]*)>([\s\S]*?)<\/ViewPoint>/g;
  for (const match of markupContent.matchAll(viewPointElementRegex)) {
    const guid = extractAttr(match[1], 'Guid');
    if (!guid || viewpointInfoMap.has(guid)) continue;
    const content = match[2];

    const viewpointFileMatch = content.match(/<Viewpoint>([^<]+)<\/Viewpoint>/);
    const snapshotFileMatch = content.match(/<Snapshot>([^<]+)<\/Snapshot>/);

    viewpointInfoMap.set(guid, {
      viewpointFile: viewpointFileMatch?.[1],
      snapshotFile: snapshotFileMatch?.[1],
    });
  }

  // Also match self-closing viewpoint references
  const simpleViewpointRefs = markupContent.matchAll(/<Viewpoints\b([^>]*)\/>/g);
  for (const match of simpleViewpointRefs) {
    const guid = extractAttr(match[1], 'Guid');
    if (guid && !viewpointInfoMap.has(guid)) {
      viewpointInfoMap.set(guid, {});
    }
  }

  // Parse each pre-indexed viewpoint file in archive order.
  for (const viewpointPath of viewpointFiles) {
    if (yielder?.shouldYield()) await yielder.yieldNow();
    try {
      const viewpointFile = zip.file(viewpointPath);
      if (!viewpointFile) continue;

      const viewpointContent = await readEntryCapped(viewpointFile, 'string', budget, yielder);
      const viewpoint = parseViewpointContent(viewpointContent, versionId);

      if (viewpoint) {
        // Get snapshot filename from markup.bcf if available
        const viewpointInfo = viewpointInfoMap.get(viewpoint.guid);
        let snapshotFile: JSZip.JSZipObject | null = null;
        let snapshotFormat = 'png';

        // First, try the snapshot filename from markup.bcf
        if (viewpointInfo?.snapshotFile) {
          const snapshotPath = `${topicFolder}/${viewpointInfo.snapshotFile}`;
          snapshotFile = zip.file(snapshotPath);
          if (viewpointInfo.snapshotFile.toLowerCase().endsWith('.jpg') ||
              viewpointInfo.snapshotFile.toLowerCase().endsWith('.jpeg')) {
            snapshotFormat = 'jpeg';
          }
        }

        // Fallback: try common naming patterns
        if (!snapshotFile) {
          const viewpointBaseName = viewpointPath.replace(/\.bcfv$/i, '');

          // Handle different naming conventions:
          // 1. Viewpoint_<guid>.bcfv -> Snapshot_<guid>.png (buildingSMART standard)
          // 2. <guid>_viewpoint.bcfv -> <guid>_snapshot.png (alternative pattern)
          // 3. viewpoint.bcfv -> snapshot.png (simple default)
          const snapshotBaseName1 = viewpointBaseName.replace(/Viewpoint_/i, 'Snapshot_');
          const snapshotBaseName2 = viewpointBaseName.replace(/_viewpoint$/i, '_snapshot');

          const pathsToTry = [
            // Pattern 1: Snapshot_<guid>.png
            `${snapshotBaseName1}.png`,
            // Pattern 2: <guid>_snapshot.png
            `${snapshotBaseName2}.png`,
            // Pattern 3: same name as viewpoint but .png
            `${viewpointBaseName}.png`,
            // Default: snapshot.png
            `${topicFolder}/snapshot.png`,
            // JPG variants
            `${snapshotBaseName1}.jpg`,
            `${snapshotBaseName2}.jpg`,
            `${viewpointBaseName}.jpg`,
            `${topicFolder}/snapshot.jpg`,
          ];

          for (const path of pathsToTry) {
            snapshotFile = zip.file(path);
            if (snapshotFile) {
              if (path.toLowerCase().endsWith('.jpg') || path.toLowerCase().endsWith('.jpeg')) {
                snapshotFormat = 'jpeg';
              }
              break;
            }
          }
        }

        if (snapshotFile) {
          const snapshotData = await readEntryCapped(snapshotFile, 'uint8array', budget, yielder);
          if (yielder?.shouldYield()) await yielder.yieldNow();
          viewpoint.snapshotData = snapshotData;
          viewpoint.snapshot = `data:image/${snapshotFormat};base64,${uint8ArrayToBase64(snapshotData)}`;
        }

        viewpoints.push(viewpoint);
      }
    } catch (error) {
      if (error instanceof BCFResourceLimitError) throw error;
      warn(`Failed to parse viewpoint ${viewpointPath}:`, error);
    }
  }

  // If no viewpoint files found, check for default snapshot
  if (viewpoints.length === 0) {
    const defaultSnapshot = zip.file(`${topicFolder}/snapshot.png`) || zip.file(`${topicFolder}/snapshot.jpg`);
    if (defaultSnapshot) {
      const isJpg = defaultSnapshot.name.toLowerCase().endsWith('.jpg');
      const snapshotData = await readEntryCapped(defaultSnapshot, 'uint8array', budget, yielder);
      if (yielder?.shouldYield()) await yielder.yieldNow();
      viewpoints.push({
        guid: topicFolder, // Use topic GUID as viewpoint GUID
        snapshot: `data:image/${isJpg ? 'jpeg' : 'png'};base64,${uint8ArrayToBase64(snapshotData)}`,
        snapshotData,
      });
    }
  }

  return viewpoints;
}

function encodeWithNodeBuffer(bytes: Uint8Array): string | null {
  const ctor: unknown = Reflect.get(globalThis, 'Buffer');
  if (typeof ctor !== 'function') return null;
  const fromFn: unknown = Reflect.get(ctor, 'from');
  if (typeof fromFn !== 'function') return null;
  const view: unknown = Reflect.apply(fromFn, ctor, [bytes.buffer, bytes.byteOffset, bytes.byteLength]);
  if (typeof view !== 'object' || view === null) return null;
  const toStringFn: unknown = Reflect.get(view, 'toString');
  if (typeof toStringFn !== 'function') return null;
  const encoded: unknown = Reflect.apply(toStringFn, view, ['base64']);
  return typeof encoded === 'string' ? encoded : null;
}

const BASE64_CHUNK_BYTES = 24_576; // multiple of 3 so only the last chunk pads, safely under JS argument limits

/**
 * Convert Uint8Array to base64 string without byte-by-byte string concatenation.
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const nativeToBase64: unknown = Reflect.get(bytes, 'toBase64');
  if (typeof nativeToBase64 === 'function') {
    const encoded: unknown = Reflect.apply(nativeToBase64, bytes, []);
    if (typeof encoded === 'string') return encoded;
  }
  const fromNode = encodeWithNodeBuffer(bytes);
  if (fromNode !== null) return fromNode;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(i, i + BASE64_CHUNK_BYTES);
    parts.push(btoa(String(Reflect.apply(String.fromCharCode, null, chunk))));
  }
  return parts.join('');
}
