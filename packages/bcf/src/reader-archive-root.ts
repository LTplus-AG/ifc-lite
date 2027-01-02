/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type JSZip from 'jszip';
import { isValidUuid } from '@ifc-lite/encoding';
import { BCFArchiveFormatError } from './archive-errors.js';
import type { ReportWarning } from './reader-warning.js';

export function isMacOsxShadowPath(path: string): boolean {
  return /(?:^|\/)__MACOSX(?:\/|$)/i.test(path);
}

/**
 * Rewrite backslash-separated entry names to `/`, in place, before anything
 * reads the archive (#5188). The ZIP spec mandates `/`, but Windows-originated
 * writers have emitted `\`, and JSZip keeps such a name verbatim (it strips a
 * leading `./`, not this). Every lookup in the reader (`zip.file()`, the
 * archive-root and topic-folder matches, the viewpoint and snapshot scans)
 * then misses the entry, and the archive reads as an empty project. Fixing the
 * names once fixes every lookup, instead of teaching each call site about both
 * separators. The writer stays strict: it only ever emits `/`.
 */
export function normalizeEntrySeparators(zip: JSZip, warn: ReportWarning): JSZip {
  for (const name of Object.keys(zip.files)) {
    if (!name.includes('\\')) continue;
    const entry = zip.files[name];
    const normalized = name.replace(/\\/g, '/');
    delete zip.files[name];
    if (zip.files[normalized]) {
      warn(`Archive entry "${name}" duplicates "${normalized}" once its backslashes are read as folder separators; keeping "${normalized}"`);
      continue;
    }
    entry.name = normalized;
    zip.files[normalized] = entry;
  }
  return zip;
}

/**
 * Look up an archive entry, accepting a case variant when the exact name is
 * absent. Topic markup is matched case-insensitively, so the archive metadata
 * (`bcf.version`, `project.bcfp`) must be too: JSZip's `file(name)` is
 * case-sensitive, and a root accepted by a case-insensitive match would
 * otherwise be read back under a name that does not exist.
 */
export function findArchiveEntry(zip: JSZip, path: string): JSZip.JSZipObject | null {
  const exact = zip.file(path);
  if (exact) return exact;
  const wanted = path.toLowerCase();
  let match = null as JSZip.JSZipObject | null;
  zip.forEach((entryPath, entry) => {
    if (!match && !entry.dir && entryPath.toLowerCase() === wanted) match = entry;
  });
  return match;
}

/** Resolve the common folder added when a project directory is zipped whole. */
export function resolveArchiveRoot(zip: JSZip): string {
  if (findArchiveEntry(zip, 'bcf.version')) return '';

  const candidates: string[] = [];
  zip.forEach((path) => {
    const match = path.match(/^(.+\/)bcf\.version$/i);
    if (match && !isMacOsxShadowPath(match[1])) candidates.push(match[1]);
  });
  if (candidates.length !== 1) {
    throw new BCFArchiveFormatError(candidates.length === 0
      ? 'Invalid BCF file: missing bcf.version'
      : 'Invalid BCF file: ambiguous bcf.version files');
  }
  return candidates[0];
}

/** Map each topic folder to the exact markup entry that matched it. */
export function discoverTopicMarkupPaths(zip: JSZip, root: string, warn: ReportWarning): Map<string, string> {
  const topicFolders = new Map<string, string>();
  zip.forEach((relativePath) => {
    const match = relativePath.match(/^(.+)\/markup\.bcf$/i);
    if (match && match[1].startsWith(root) && !isMacOsxShadowPath(match[1])) {
      if (topicFolders.has(match[1])) {
        warn(`Multiple markup.bcf entries in ${match[1]}: keeping the first one read`);
      } else {
        topicFolders.set(match[1], relativePath);
      }
    } else if (/(?:^|\/)markup\.bcf$/i.test(relativePath) && !isMacOsxShadowPath(relativePath)) {
      // A markup.bcf no topic folder can claim (at the archive root, or beside
      // bcf.version rather than in a topic folder under it). Its topic is not
      // read, and that must be reported, not look like an empty project (#5188).
      warn(`markup.bcf entry "${relativePath}" is not inside a topic folder under the archive root "${root || '/'}"; its topic was not read`);
    }
  });
  return topicFolders;
}

/** Indexed archive entries belonging to one topic folder. */
export interface TopicFileIndex {
  /** `.bcfv` entry paths under the topic folder, in archive order. */
  viewpoints: string[];
  /**
   * Case-folded full archive path -> JSZip entry for O(1) topic-scoped lookup,
   * or `null` when several entries differ only by case and none can be chosen.
   */
  entries: Map<string, JSZip.JSZipObject | null>;
}

/** One folder on the way to a topic; `index` is set when it is a topic folder. */
interface TopicFolderNode {
  children: Map<string, TopicFolderNode>;
  index?: TopicFileIndex;
}

/**
 * Index `.bcfv` paths and lowercase entry lookups under each topic folder in a
 * single pass over the archive. Stops at the first path segment leading to no
 * topic so deep non-topic paths cost O(1).
 */
export function indexTopicFiles(
  zip: JSZip,
  topicFolders: Iterable<string>,
  root = '',
  warn?: ReportWarning,
): Map<string, TopicFileIndex> {
  const result = new Map<string, TopicFileIndex>();
  const archive: TopicFolderNode = { children: new Map() };
  for (const folder of topicFolders) {
    let node = archive;
    for (const segment of folder.split('/')) {
      let child = node.children.get(segment);
      if (!child) node.children.set(segment, child = { children: new Map() });
      node = child;
    }
    result.set(folder, node.index ??= { viewpoints: [], entries: new Map() });
  }
  const missingMarkupFolders = new Set<string>();
  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    let node: TopicFolderNode | undefined = archive;
    let start = 0;
    let lowerPath: string | undefined;
    let isBcfv = false;
    let matchedTopic = false;
    for (let end = relativePath.indexOf('/'); end !== -1; end = relativePath.indexOf('/', start)) {
      node = node.children.get(relativePath.slice(start, end));
      if (!node) break;
      if (node.index) {
        matchedTopic = true;
        if (lowerPath === undefined) {
          lowerPath = relativePath.toLowerCase();
          isBcfv = lowerPath.endsWith('.bcfv');
        }
        node.index.entries.set(lowerPath, node.index.entries.has(lowerPath) ? null : entry);
        if (isBcfv) {
          node.index.viewpoints.push(relativePath);
        }
      }
      start = end + 1;
    }
    if (
      !matchedTopic
      && warn
      && /\.bcfv$/i.test(relativePath)
      && (!root || relativePath.startsWith(root))
      && !isMacOsxShadowPath(relativePath)
    ) {
      const lastSlash = relativePath.lastIndexOf('/');
      if (
        lastSlash > root.length
        && relativePath.indexOf('/', root.length) === lastSlash
        && isValidUuid(relativePath.slice(root.length, lastSlash))
      ) {
        const folder = relativePath.slice(0, lastSlash);
        if (!missingMarkupFolders.has(folder)) {
          missingMarkupFolders.add(folder);
          warn(`Topic folder "${folder}" is missing markup.bcf; its topic was not read`);
        }
      }
    }
  });
  return result;
}

/**
 * The `.bcfv` entries under each topic folder, in archive order, from one pass
 * over the archive.
 */
export function indexTopicViewpointPaths(zip: JSZip, topicFolders: Iterable<string>): Map<string, string[]> {
  const indexed = indexTopicFiles(zip, topicFolders);
  const viewpointPaths = new Map<string, string[]>();
  for (const [folder, info] of indexed) {
    viewpointPaths.set(folder, info.viewpoints);
  }
  return viewpointPaths;
}
