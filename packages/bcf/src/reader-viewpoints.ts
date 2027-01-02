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
import { readEntryCapped, type ExpansionBudget } from './reader-limits.js';
import { extractAttr } from './reader-markup.js';
import { extractElement } from './xml-text.js';

/** Case-folded path -> entry, `null` when the folded name is ambiguous (see `indexTopicFiles`). */
type TopicEntries = ReadonlyMap<string, JSZip.JSZipObject | null>;

interface MarkupViewpointDecl {
  guid: string;
  viewpointFile?: string;
  snapshotFile?: string;
}

/**
 * Normalize a markup-declared relative path inside a topic folder and reject
 * absolute or parent-escaping paths.
 */
function normalizeRelativeTopicPath(relativeName: string): string | null {
  const normalized = relativeName.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
    return null;
  }
  return normalized;
}

/**
 * Resolve a path under `topicFolder` in O(1): the exact name, else its only case
 * variant from the topic-scoped index (never scanning the whole archive).
 */
function resolveTopicPath(
  zip: JSZip,
  topicEntries: TopicEntries | undefined,
  fullPath: string,
): JSZip.JSZipObject | null {
  const exact = zip.file(fullPath);
  if (exact && !exact.dir) return exact;
  return topicEntries?.get(fullPath.toLowerCase()) ?? null;
}

function resolveTopicRelative(
  zip: JSZip,
  topicEntries: TopicEntries | undefined,
  topicFolder: string,
  relativeName: string,
): JSZip.JSZipObject | null {
  const normalized = normalizeRelativeTopicPath(relativeName);
  if (!normalized) return null;
  return resolveTopicPath(zip, topicEntries, `${topicFolder}/${normalized}`);
}

/**
 * Parse `<Viewpoints Guid="...">` (BCF 2.1) and `<ViewPoint Guid="...">`
 * (BCF 3.0) declarations in document order, preserving snapshot-only entries
 * that omit `<Viewpoint>`.
 */
function parseMarkupViewpoints(markupContent: string): MarkupViewpointDecl[] {
  const raw: Array<{ pos: number; decl: MarkupViewpointDecl }> = [];

  for (const match of markupContent.matchAll(/<Viewpoints\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/Viewpoints>/g)) {
    const guid = extractAttr(match[1], 'Guid');
    if (!guid) continue;
    const body = match[2];
    raw.push({
      pos: match.index ?? 0,
      decl: {
        guid,
        viewpointFile: extractElement(body, 'Viewpoint')?.trim() || undefined,
        snapshotFile: extractElement(body, 'Snapshot')?.trim() || undefined,
      },
    });
  }

  for (const match of markupContent.matchAll(/<ViewPoint\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/ViewPoint>/g)) {
    const guid = extractAttr(match[1], 'Guid');
    if (!guid) continue;
    const body = match[2];
    raw.push({
      pos: match.index ?? 0,
      decl: {
        guid,
        viewpointFile: extractElement(body, 'Viewpoint')?.trim() || undefined,
        snapshotFile: extractElement(body, 'Snapshot')?.trim() || undefined,
      },
    });
  }

  // Self-closing <Viewpoints Guid="..."/> (2.1) or <ViewPoint Guid="..."/> (3.0);
  // excludes lowercase <Viewpoint Guid="..."/> inside <Comment>.
  for (const match of markupContent.matchAll(/<View(?:points|Point)\b((?:[^>"']|"[^"]*"|'[^']*')*)\/>/g)) {
    const guid = extractAttr(match[1], 'Guid');
    if (!guid) continue;
    raw.push({ pos: match.index ?? 0, decl: { guid } });
  }

  raw.sort((a, b) => a.pos - b.pos);
  const seen = new Set<string>();
  const result: MarkupViewpointDecl[] = [];
  for (const { decl } of raw) {
    // Exact case: BCF 2.1 GUIDs that differ only by case are distinct viewpoints.
    if (seen.has(decl.guid)) continue;
    seen.add(decl.guid);
    result.push(decl);
  }
  return result;
}

function snapshotMimeFormat(entryName: string): 'jpeg' | 'png' {
  return /\.jpe?g$/i.test(entryName) ? 'jpeg' : 'png';
}

async function readSnapshotFields(snapshotFile: JSZip.JSZipObject, budget: ExpansionBudget, usedEntries?: Set<string>): Promise<{ snapshot: string; snapshotData: Uint8Array }> {
  usedEntries?.add(snapshotFile.name);
  const snapshotData = await readEntryCapped(snapshotFile, 'uint8array', budget);
  const format = snapshotMimeFormat(snapshotFile.name);
  return {
    snapshotData,
    snapshot: `data:image/${format};base64,${uint8ArrayToBase64(snapshotData)}`,
  };
}

function viewpointSpecificSnapshotPaths(topicFolder: string, viewpointPath: string, guid: string): string[] {
  const viewpointBaseName = viewpointPath.replace(/\.bcfv$/i, '');
  const snapshotBaseName1 = viewpointBaseName.replace(/Viewpoint_/i, 'Snapshot_');
  const snapshotBaseName2 = viewpointBaseName.replace(/_viewpoint$/i, '_snapshot');
  const safeGuid = normalizeRelativeTopicPath(guid);
  const paths = [
    `${snapshotBaseName1}.png`,
    `${snapshotBaseName2}.png`,
    `${viewpointBaseName}.png`,
    `${snapshotBaseName1}.jpg`,
    `${snapshotBaseName2}.jpg`,
    `${viewpointBaseName}.jpg`,
  ];
  if (safeGuid) {
    paths.push(
      `${topicFolder}/Snapshot_${safeGuid}.png`,
      `${topicFolder}/${safeGuid}_snapshot.png`,
      `${topicFolder}/Snapshot_${safeGuid}.jpg`,
      `${topicFolder}/${safeGuid}_snapshot.jpg`,
    );
  }
  return paths;
}

/**
 * Resolve a snapshot entry for a `.bcfv` viewpoint.
 * - When `<Snapshot>` is declared and present, use it directly.
 * - When `<Snapshot>` is declared but missing, warn and fall back only to this
 *   viewpoint's own unclaimed `Snapshot_<guid>` / stem-matched snapshot (never
 *   to topic-level `snapshot.png`).
 * - When `<Snapshot>` is omitted, try unclaimed viewpoint-specific names first,
 *   and allow topic-level `snapshot.png`/`snapshot.jpg` only when unclaimed and
 *   either this is `viewpoint.bcfv` or the sole viewpoint in the topic.
 */
function resolveViewpointSnapshotEntry(
  zip: JSZip,
  topicEntries: TopicEntries | undefined,
  topicFolder: string,
  viewpointPath: string,
  guid: string,
  declaredSnapshotFile: string | undefined,
  claimedSnapshots: Set<string>,
  totalViewpointCount: number,
  warn: ReportWarning,
): JSZip.JSZipObject | null {
  const pathsToTry = viewpointSpecificSnapshotPaths(topicFolder, viewpointPath, guid);

  if (declaredSnapshotFile !== undefined) {
    const declared = resolveTopicRelative(zip, topicEntries, topicFolder, declaredSnapshotFile);
    if (declared) return declared;
    warn(`Declared snapshot "${declaredSnapshotFile}" not found in ${topicFolder}`);
  } else {
    const relativeLower = viewpointPath.startsWith(`${topicFolder}/`)
      ? viewpointPath.slice(topicFolder.length + 1).toLowerCase()
      : viewpointPath.toLowerCase();
    if (relativeLower === 'viewpoint.bcfv' || totalViewpointCount <= 1) {
      pathsToTry.push(`${topicFolder}/snapshot.png`, `${topicFolder}/snapshot.jpg`);
    }
  }

  for (const path of pathsToTry) {
    const entry = resolveTopicPath(zip, topicEntries, path);
    if (entry && !claimedSnapshots.has(entry.name)) {
      claimedSnapshots.add(entry.name);
      return entry;
    }
  }
  return null;
}

/**
 * Parse viewpoints from the BCF archive
 */
export async function parseViewpoints(
  zip: JSZip,
  topicFolder: string,
  /** The `.bcfv` entries under `topicFolder`, in archive order. */
  viewpointFiles: readonly string[],
  markupContent: string,
  budget: ExpansionBudget,
  versionId: '2.1' | '3.0',
  warn: ReportWarning,
  /** Optional topic-scoped lowercase entry map from `indexTopicFiles`. */
  topicEntries?: TopicEntries,
  usedEntries?: Set<string>,
): Promise<BCFViewpoint[]> {
  const viewpoints: BCFViewpoint[] = [];
  const declaredDecls = parseMarkupViewpoints(markupContent);
  const totalViewpointCount = Math.max(declaredDecls.length, viewpointFiles.length);

  // Reserve all snapshots explicitly named in markup so another viewpoint's
  // fallback search can never steal them (e.g. viewpoint A's `snapshot.png`
  // being attached to snapshot-less viewpoint B).
  const claimedSnapshots = new Set<string>();
  for (const decl of declaredDecls) {
    if (!decl.snapshotFile) continue;
    const entry = resolveTopicRelative(zip, topicEntries, topicFolder, decl.snapshotFile);
    if (entry) claimedSnapshots.add(entry.name);
  }

  const consumedBcfvPaths = new Set<string>();
  const emittedGuids = new Set<string>();
  const parsedBcfvCache = new Map<string, BCFViewpoint | null>();

  const loadBcfv = async (entryPath: string, entryObj?: JSZip.JSZipObject): Promise<BCFViewpoint | null> => {
    if (parsedBcfvCache.has(entryPath)) {
      return parsedBcfvCache.get(entryPath) ?? null;
    }
    const file = entryObj ?? resolveTopicPath(zip, topicEntries, entryPath);
    if (!file) {
      parsedBcfvCache.set(entryPath, null);
      return null;
    }
    usedEntries?.add(file.name);
    try {
      const content = await readEntryCapped(file, 'string', budget);
      const parsed = parseViewpointContent(content, versionId);
      parsedBcfvCache.set(entryPath, parsed);
      return parsed;
    } catch (error) {
      if (error instanceof BCFResourceLimitError) throw error;
      warn(`Failed to parse viewpoint ${file.name}:`, error);
      parsedBcfvCache.set(entryPath, null);
      return null;
    }
  };

  // Match an unused `.bcfv` by internal VisualizationInfo/@Guid before falling
  // back to snapshot-only, so a declaration omitting or misnaming `<Viewpoint>`
  // does not split one viewpoint into two duplicate-GUID entries. A GUID in
  // another case matches only when it is the sole candidate and no other
  // declaration names it exactly.
  const declaredGuids = new Set(declaredDecls.map((decl) => decl.guid));
  const findUnusedBcfvByGuid = async (guid: string): Promise<{ path: string; viewpoint: BCFViewpoint } | null> => {
    const target = guid.toLowerCase();
    const caseVariants: Array<{ path: string; viewpoint: BCFViewpoint }> = [];
    for (const candidatePath of viewpointFiles) {
      if (consumedBcfvPaths.has(candidatePath)) continue;
      const parsed = await loadBcfv(candidatePath);
      if (!parsed) continue;
      if (parsed.guid === guid) return { path: candidatePath, viewpoint: parsed };
      if (parsed.guid.toLowerCase() === target && !declaredGuids.has(parsed.guid)) {
        caseVariants.push({ path: candidatePath, viewpoint: parsed });
      }
    }
    return caseVariants.length === 1 ? caseVariants[0] : null;
  };

  // 1. Drive viewpoint import from markup declarations in document order.
  for (const decl of declaredDecls) {
    let matchedPath: string | null = null;
    let matchedViewpoint: BCFViewpoint | null = null;

    if (decl.viewpointFile) {
      const entry = resolveTopicRelative(zip, topicEntries, topicFolder, decl.viewpointFile);
      if (entry) {
        consumedBcfvPaths.add(entry.name);
        matchedPath = entry.name;
        matchedViewpoint = await loadBcfv(entry.name, entry);
      } else {
        warn(`Declared viewpoint "${decl.viewpointFile}" not found in ${topicFolder}`);
      }
    }

    if (!matchedViewpoint && !matchedPath) {
      const byGuid = await findUnusedBcfvByGuid(decl.guid);
      if (byGuid) {
        consumedBcfvPaths.add(byGuid.path);
        matchedPath = byGuid.path;
        matchedViewpoint = byGuid.viewpoint;
      }
    }

    if (matchedViewpoint && matchedPath) {
      if (emittedGuids.has(matchedViewpoint.guid)) continue;
      emittedGuids.add(matchedViewpoint.guid);
      const snapshotFile = resolveViewpointSnapshotEntry(
        zip, topicEntries, topicFolder, matchedPath, matchedViewpoint.guid,
        decl.snapshotFile, claimedSnapshots, totalViewpointCount, warn,
      );
      if (snapshotFile) {
        try {
          Object.assign(matchedViewpoint, await readSnapshotFields(snapshotFile, budget, usedEntries));
        } catch (error) {
          if (error instanceof BCFResourceLimitError) throw error;
          warn(`Failed to read snapshot ${snapshotFile.name}:`, error);
        }
      }
      viewpoints.push(matchedViewpoint);
      continue;
    }

    // True snapshot-only viewpoint entry (no matching `.bcfv` in the archive).
    if (decl.snapshotFile && !emittedGuids.has(decl.guid)) {
      const snapshotFile = resolveTopicRelative(zip, topicEntries, topicFolder, decl.snapshotFile);
      if (snapshotFile) {
        try {
          const fields = await readSnapshotFields(snapshotFile, budget, usedEntries);
          emittedGuids.add(decl.guid);
          viewpoints.push({ guid: decl.guid, ...fields });
        } catch (error) {
          if (error instanceof BCFResourceLimitError) throw error;
          warn(`Failed to read snapshot ${snapshotFile.name}:`, error);
        }
      } else {
        warn(`Declared snapshot "${decl.snapshotFile}" not found in ${topicFolder}`);
      }
    }
  }

  // 2. Load any `.bcfv` entries in the topic folder not already consumed by
  // markup declarations (legacy archives that omit `<Viewpoints>` entries).
  for (const viewpointPath of viewpointFiles) {
    if (consumedBcfvPaths.has(viewpointPath)) continue;
    const viewpoint = await loadBcfv(viewpointPath);
    if (!viewpoint || emittedGuids.has(viewpoint.guid)) continue;

    emittedGuids.add(viewpoint.guid);
    const snapshotFile = resolveViewpointSnapshotEntry(
      zip, topicEntries, topicFolder, viewpointPath, viewpoint.guid,
      undefined, claimedSnapshots, totalViewpointCount, warn,
    );
    if (snapshotFile) {
      try {
        Object.assign(viewpoint, await readSnapshotFields(snapshotFile, budget, usedEntries));
      } catch (error) {
        if (error instanceof BCFResourceLimitError) throw error;
        warn(`Failed to read snapshot ${snapshotFile.name}:`, error);
      }
    }
    viewpoints.push(viewpoint);
  }

  // 3. If no viewpoints were declared or found, check for a standalone default snapshot.
  if (viewpoints.length === 0 && declaredDecls.length === 0) {
    const defaultSnapshot =
      resolveTopicPath(zip, topicEntries, `${topicFolder}/snapshot.png`) ||
      resolveTopicPath(zip, topicEntries, `${topicFolder}/snapshot.jpg`);
    if (defaultSnapshot) {
      const fields = await readSnapshotFields(defaultSnapshot, budget, usedEntries);
      viewpoints.push({ guid: topicFolder, ...fields });
    }
  }

  return viewpoints;
}

/** Bytes per `btoa` call: a multiple of three, so only the last chunk can need padding. */
const BASE64_CHUNK_BYTES = 12_288;

/**
 * Convert Uint8Array to base64 string
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_BYTES) {
    // Not a spread: that copies the bytes through an iterator and is several times slower.
    const binary: string = Reflect.apply(String.fromCharCode, null, bytes.subarray(i, i + BASE64_CHUNK_BYTES));
    parts.push(btoa(binary));
  }
  return parts.join('');
}
