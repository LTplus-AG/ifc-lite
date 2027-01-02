/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Private lazy attachment storage carried across spread copies via an unexported enumerable Symbol. */

import type JSZip from 'jszip';
import type { BCFProject, BCFTopic } from './types.js';
import { isMacOsxShadowPath } from './reader-archive-root.js';
import { MAX_BCF_ENTRIES, MAX_BCF_EXPANDED_BYTES, readOptionalEntryCapped, type ExpansionBudget } from './reader-limits.js';
import type { ReportWarning } from './reader-warning.js';
import type { BcfArchive } from './writer-archive.js';
import { viewpointFileName, type ViewpointFileName } from './writer-viewpoint-filename.js';

export interface KeptProject { files?: Map<string, JSZip.JSZipObject>; maxEntries: number; maxExpandedBytes: number; }
export interface KeptTopic { files: Map<string, JSZip.JSZipObject>; }

const KEPT = Symbol('bcf.keptFiles');
const keptProjects = new WeakMap<object, KeptProject>();
const keptTopics = new WeakMap<object, KeptTopic>();

function getKept<T>(obj: object, map: WeakMap<object, T>): T | undefined {
  const token: unknown = Reflect.get(obj, KEPT);
  return typeof token === 'object' && token !== null ? map.get(token) : undefined;
}
function attach<T>(obj: object, map: WeakMap<object, T>, data: T): void {
  const token = Object.freeze({});
  map.set(token, data);
  Reflect.set(obj, KEPT, token);
}
export const getKeptProject = (project: BCFProject): KeptProject | undefined => getKept(project, keptProjects);
export const getKeptTopic = (topic: BCFTopic): KeptTopic | undefined => getKept(topic, keptTopics);

/** Reject absolute, backslash, colon, NUL, empty-segment, `.` or `..` paths without splitting. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.endsWith('/') || path.includes('\\') || path.includes(':') || path.includes('\0')) return false;
  for (let start = 0; ;) {
    const end = path.indexOf('/', start);
    const len = (end === -1 ? path.length : end) - start;
    if (len === 0 || (len === 1 && path.charCodeAt(start) === 46)
      || (len === 2 && path.charCodeAt(start) === 46 && path.charCodeAt(start + 1) === 46)) return false;
    if (end === -1) return true;
    start = end + 1;
  }
}

/** Attach unread zip entries to their owning topic or project without unpacking them. */
export function attachKeptFiles(
  project: BCFProject, zip: JSZip, root: string,
  topicOwners: ReadonlyMap<string, BCFTopic | undefined>, usedEntries: ReadonlySet<string>,
  limits: { maxEntries: number; maxExpandedBytes: number }, warn: ReportWarning,
): void {
  const projectFiles = new Map<string, JSZip.JSZipObject>();
  const topicFiles = new Map<BCFTopic, Map<string, JSZip.JSZipObject>>();
  const folderLengths = new Set(Array.from(topicOwners.keys(), (folder) => folder.length));

  for (const entry of Object.values(zip.files)) {
    const { name } = entry;
    if (entry.dir || !name.startsWith(root) || usedEntries.has(name) || isMacOsxShadowPath(name)) continue;
    let owner: BCFTopic | undefined;
    let inTopicFolder = false;
    let relPath = root ? name.slice(root.length) : name;
    for (let i = name.lastIndexOf('/'); i > 0 && i >= root.length; i = name.lastIndexOf('/', i - 1)) {
      if (!folderLengths.has(i)) continue;
      const folder = name.slice(0, i);
      if (topicOwners.has(folder)) { inTopicFolder = true; owner = topicOwners.get(folder); relPath = name.slice(i + 1); break; }
    }
    const lower = relPath.toLowerCase();
    if (inTopicFolder ? (!owner || lower === 'markup.bcf') : (lower === 'bcf.version' || lower === 'project.bcfp' || lower === 'markup.bcf')) continue;
    if (!isSafeRelativePath(relPath)) { warn(`Skipped unsafe attachment path "${name}"`); continue; }
    if (owner) {
      let map = topicFiles.get(owner);
      if (!map) topicFiles.set(owner, map = new Map());
      map.set(relPath, entry);
    } else {
      projectFiles.set(relPath, entry);
    }
  }

  for (const [topic, files] of topicFiles) attach(topic, keptTopics, { files });
  const customLimits = limits.maxEntries !== MAX_BCF_ENTRIES || limits.maxExpandedBytes !== MAX_BCF_EXPANDED_BYTES;
  if (projectFiles.size > 0 || (topicFiles.size > 0 && customLimits)) {
    attach(project, keptProjects, { ...(projectFiles.size > 0 ? { files: projectFiles } : {}), ...limits });
  }
}

function wouldInferKeptSnapshot(bcfvName: string, keptImages: ReadonlySet<string>): boolean {
  if (keptImages.size === 0) return false;
  if (bcfvName.toLowerCase() === 'viewpoint.bcfv' && keptImages.has('snapshot')) return true;
  const stem = bcfvName.replace(/\.bcfv$/i, '');
  return keptImages.has(stem.toLowerCase())
    || keptImages.has(stem.replace(/Viewpoint_/i, 'Snapshot_').toLowerCase())
    || keptImages.has(stem.replace(/_viewpoint$/i, '_snapshot').toLowerCase());
}

/** Keep main's viewpoint/snapshot names unless a kept file collides (case-insensitive) or would be inferred as a snapshot. */
export function allocateViewpointNames(
  baseNames: readonly string[], specs: ReadonlyArray<{ needsBcfv: boolean; snapshotExt?: 'png' | 'jpg' }>,
  keptFiles?: ReadonlyMap<string, JSZip.JSZipObject>,
): ViewpointFileName[] {
  if (!keptFiles || keptFiles.size === 0) return baseNames.map((baseName, i) => viewpointFileName(baseName, i));
  const reserved = new Set<string>(['markup.bcf']);
  const keptImages = new Set<string>();
  for (const relPath of keptFiles.keys()) {
    const lower = relPath.toLowerCase();
    reserved.add(lower);
    const slash = lower.indexOf('/');
    if (slash !== -1) reserved.add(lower.slice(0, slash));
    const imgMatch = lower.match(/^([^/]+)\.(?:png|jpe?g)$/);
    if (imgMatch) keptImages.add(imgMatch[1]);
  }
  const pick = (def: string, alt: (n?: number) => string, taken: (c: string) => boolean) => {
    if (!taken(def)) return def;
    let cand = alt();
    for (let n = 2; taken(cand); n++) cand = alt(n);
    return cand;
  };
  return baseNames.map((baseName, i) => {
    const { viewpointFile, snapshotBase } = viewpointFileName(baseName, i);
    const { needsBcfv, snapshotExt } = specs[i];
    const bcfv = needsBcfv
      ? pick(viewpointFile, (n) => `${baseName}_viewpoint${n ? `-${n}` : ''}.bcfv`,
        (c) => reserved.has(c.toLowerCase()) || (!snapshotExt && wouldInferKeptSnapshot(c, keptImages)))
      : viewpointFile;
    if (needsBcfv) reserved.add(bcfv.toLowerCase());
    const snapBase = snapshotExt
      ? pick(snapshotBase, (n) => `${baseName}_snapshot${n ? `-${n}` : ''}`,
        (b) => reserved.has(`${b}.${snapshotExt}`.toLowerCase()))
      : snapshotBase;
    if (snapshotExt) reserved.add(`${snapBase}.${snapshotExt}`.toLowerCase());
    return { viewpointFile: bcfv, snapshotBase: snapBase };
  });
}

/** Lazily unpack and write kept entries after main entries, skipping any that break limits or fail to unpack. */
export async function writeKeptArchiveFiles(
  zip: BcfArchive, keptProject: KeptProject | undefined,
  entries: ReadonlyArray<{ path: string; entry: JSZip.JSZipObject }>,
): Promise<void> {
  if (entries.length === 0) return;
  const maxEntries = keptProject?.maxEntries ?? MAX_BCF_ENTRIES;
  const maxExpandedBytes = keptProject?.maxExpandedBytes ?? MAX_BCF_EXPANDED_BYTES;
  const budget: ExpansionBudget = { used: zip.totalBytes, limit: maxExpandedBytes };
  for (const { path, entry } of entries) {
    if (!isSafeRelativePath(path)) { console.warn(`[BCF] Skipping kept attachment with unsafe path "${path}"`); continue; }
    if (zip.entryCount + 1 > maxEntries) { console.warn(`[BCF] Skipping kept attachment "${path}": exceeds entry limit (${maxEntries})`); continue; }
    let bytes: Uint8Array | null;
    try { bytes = await readOptionalEntryCapped(entry, budget); }
    catch (error) { console.warn(`[BCF] Skipping kept attachment "${path}": failed to unpack`, error); continue; }
    if (bytes === null) { console.warn(`[BCF] Skipping kept attachment "${path}": exceeds expanded size limit (${maxExpandedBytes} bytes)`); continue; }
    zip.file(path, bytes);
  }
}
