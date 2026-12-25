/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF file reader
 *
 * Parses .bcfzip files into BCFProject structure
 */

import type JSZip from 'jszip';
import { BCFArchiveFormatError, BCFResourceLimitError, loadBcfArchive } from './archive-errors.js';
import { extractElement, unescapeXml, parseLabels } from './xml-text.js';
import type {
  BCFProject,
  BCFTopic,
  BCFVersion,
  BCFExtensions,
} from './types.js';
import {
  discoverTopicMarkupPaths,
  findArchiveEntry,
  indexTopicViewpointPaths,
  normalizeEntrySeparators,
  resolveArchiveRoot,
} from './reader-archive-root.js';
import { createWarningReporter, reportVersionWarning, type ReportWarning } from './reader-warning.js';
import {
  MAX_BCF_ARCHIVE_BYTES,
  MAX_BCF_ENTRIES,
  MAX_BCF_EXPANDED_BYTES,
  assertArchiveWithinLimits,
  countRawZipRecords,
  createSliceYielder,
  readEntryCapped,
  type ExpansionBudget,
  type SliceYielder,
} from './reader-limits.js';
import {
  extractAttr,
  extractBimSnippet,
  extractDocumentReferences,
  parseComments,
  parseHeaderFiles,
} from './reader-markup.js';
import { parseViewpoints } from './reader-viewpoints.js';

/**
 * Parse a BCF file (.bcfzip) into a BCFProject
 *
 * @param file - BCF file as File, Blob, or ArrayBuffer
 * @param limits - Optional resource caps and callback for skipped archive items
 * @returns Parsed BCF project
 */
export async function readBCF(
  file: File | Blob | ArrayBuffer | Uint8Array,
  limits?: { maxArchiveBytes?: number; maxEntries?: number; maxExpandedBytes?: number; onWarning?: (message: string, kind: 'skipped' | 'version') => void },
): Promise<BCFProject> {
  const maxArchiveBytes = limits?.maxArchiveBytes ?? MAX_BCF_ARCHIVE_BYTES;
  const maxEntries = limits?.maxEntries ?? MAX_BCF_ENTRIES;
  const maxExpandedBytes = limits?.maxExpandedBytes ?? MAX_BCF_EXPANDED_BYTES;

  const inputBytes = file instanceof ArrayBuffer || file instanceof Uint8Array
    ? file.byteLength
    : file.size;
  if (inputBytes > maxArchiveBytes) {
    throw new BCFResourceLimitError(
      `BCF archive rejected: ${inputBytes} bytes exceeds cap ${maxArchiveBytes}`,
    );
  }

  const bytes = file instanceof ArrayBuffer
    ? new Uint8Array(file)
    : file instanceof Uint8Array
      ? file
      : new Uint8Array(await file.arrayBuffer());
  const yielder = createSliceYielder();
  const rawRecords = countRawZipRecords(bytes);
  if (rawRecords > maxEntries) {
    throw new BCFResourceLimitError(`BCF archive rejected: ${rawRecords} raw records exceeds cap ${maxEntries}`);
  }
  if (yielder.shouldYield()) await yielder.yieldNow();

  const warn = createWarningReporter(limits?.onWarning);
  const zip = normalizeEntrySeparators(await loadBcfArchive(bytes), warn);
  if (yielder.shouldYield()) await yielder.yieldNow();
  assertArchiveWithinLimits(zip, maxEntries, maxExpandedBytes);
  const budget: ExpansionBudget = { used: 0, limit: maxExpandedBytes };
  const root = resolveArchiveRoot(zip);

  // Read version file
  const version = await readVersionFile(zip, budget, root, limits?.onWarning, yielder);

  // Read project file (optional)
  const { projectId, name, extensions } = await readProjectFile(zip, budget, root, yielder);

  // Read topics
  const topics = await readTopics(zip, budget, version.versionId, root, warn, yielder);

  return {
    version: version.versionId,
    projectId,
    name,
    topics,
    extensions,
  };
}

/**
 * Read bcf.version file
 */
async function readVersionFile(
  zip: JSZip,
  budget: ExpansionBudget,
  root: string,
  onWarning?: (message: string, kind: 'skipped' | 'version') => void,
  yielder?: SliceYielder,
): Promise<BCFVersion> {
  const versionFile = findArchiveEntry(zip, `${root}bcf.version`);
  if (!versionFile) {
    throw new BCFArchiveFormatError('Invalid BCF file: missing bcf.version');
  }

  const content = await readEntryCapped(versionFile, 'string', budget, yielder);
  const versionMatch = content.match(/VersionId="([^"]+)"/);

  if (!versionMatch) {
    throw new BCFArchiveFormatError('Invalid BCF version file: could not parse VersionId');
  }

  const versionId = versionMatch[1] as '2.1' | '3.0';
  if (versionId !== '2.1' && versionId !== '3.0') {
    reportVersionWarning(`Unsupported BCF version: ${versionId}, treating as 2.1`, onWarning);
  }

  return {
    versionId: versionId === '3.0' ? '3.0' : '2.1',
    detailedVersion: versionMatch[1],
  };
}

/**
 * Read project.bcfp file (optional)
 */
async function readProjectFile(zip: JSZip, budget: ExpansionBudget, root: string, yielder?: SliceYielder): Promise<{
  projectId?: string;
  name?: string;
  extensions?: BCFExtensions;
}> {
  const projectFile = findArchiveEntry(zip, `${root}project.bcfp`);
  if (!projectFile) {
    return {};
  }

  const content = await readEntryCapped(projectFile, 'string', budget, yielder);

  const projectIdMatch = content.match(/ProjectId="([^"]+)"/); // unescaped below, same reason as extractElement underneath
  // extractElement, not a raw regex: writeProjectFile escapes the name with
  // escapeXml, so a raw match hands back the literal entities (`A &amp; B`) and
  // the next export escapes them again. Every other element in this reader goes
  // through extractElement precisely so the escape has an inverse.
  const name = extractElement(content, 'Name');

  return {
    projectId: projectIdMatch?.[1] !== undefined ? unescapeXml(projectIdMatch[1]) : undefined,
    name,
  };
}

/**
 * Read all topics from the BCF archive
 */
async function readTopics(
  zip: JSZip,
  budget: ExpansionBudget,
  versionId: '2.1' | '3.0',
  root: string,
  warn: ReportWarning,
  yielder: SliceYielder,
): Promise<Map<string, BCFTopic>> {
  const topics = new Map<string, BCFTopic>();

  // Match at any depth so zipped project folders are read. Deduplicate on
  // parsed Guid below when two folders refer to the same topic (#3960).
  const topicFolders = discoverTopicMarkupPaths(zip, root, warn);
  const bcfvByFolder = indexTopicViewpointPaths(zip, topicFolders);

  // Parse each topic in deterministic archive order so warnings, duplicate-Guid
  // tie-breaking, and expansion-budget errors stay identical across runs.
  for (const [topicGuid, markupPath] of topicFolders) {
    if (yielder.shouldYield()) await yielder.yieldNow();
    try {
      const topic = await readTopic(
        zip,
        topicGuid,
        markupPath,
        budget,
        versionId,
        warn,
        bcfvByFolder.get(topicGuid) ?? [],
        yielder,
      );
      if (topic) {
        // A second topic folder whose internal Topic/@Guid collides with one
        // already parsed must not silently overwrite it in the map -- that
        // would drop a whole topic with no signal the caller could ever act
        // on (#3960). Keep the first occurrence (folder map iteration order
        // is insertion order, so this is deterministic) and warn, the same
        // way every other "skip this piece, keep going" decision in this
        // function is already reported.
        if (topics.has(topic.guid)) {
          warn(
            `Duplicate topic Guid ${topic.guid}: folder "${topicGuid}" collides with an ` +
              `already-read topic folder and is being dropped. Keeping the first one read.`,
          );
          continue;
        }
        topics.set(topic.guid, topic);
      }
    } catch (error) {
      if (error instanceof BCFResourceLimitError) throw error;
      warn(`Failed to parse topic ${topicGuid}:`, error);
    }
  }

  return topics;
}

/**
 * Read a single topic from the BCF archive
 */
async function readTopic(
  zip: JSZip,
  topicFolder: string,
  markupPath: string,
  budget: ExpansionBudget,
  versionId: '2.1' | '3.0',
  warn: ReportWarning,
  viewpointFiles: readonly string[],
  yielder: SliceYielder,
): Promise<BCFTopic | null> {
  const markupFile = zip.file(markupPath);
  if (!markupFile) {
    return null;
  }

  const markupContent = await readEntryCapped(markupFile, 'string', budget, yielder);

  // Parse Topic element. Attributes are captured generically (not anchored to
  // Guid being first) and pulled out with extractAttr, so a spec-legal file
  // that orders attributes differently from our own writer still parses.
  const topicMatch = markupContent.match(/<Topic\b([^>]*)>([\s\S]*?)<\/Topic>/);
  if (!topicMatch) {
    warn(`Invalid markup.bcf in ${topicFolder}: missing Topic element`);
    return null;
  }

  const topicAttrs = topicMatch[1];
  const guid = extractAttr(topicAttrs, 'Guid');
  if (!guid) {
    warn(`Invalid markup.bcf in ${topicFolder}: could not read Topic Guid attribute`);
    return null;
  }
  const topicContent = topicMatch[2];

  // Header (source IFC files) sits before Topic in the markup, so parse it from
  // the whole document rather than the Topic body.
  const header = parseHeaderFiles(markupContent);

  // Extract topic attributes
  const topicType = extractAttr(topicAttrs, 'TopicType');
  const topicStatus = extractAttr(topicAttrs, 'TopicStatus');

  // Extract topic elements
  const title = extractElement(topicContent, 'Title') || 'Untitled';
  const description = extractElement(topicContent, 'Description');
  const priority = extractElement(topicContent, 'Priority');
  const index = extractElement(topicContent, 'Index');
  const parsedIndex = index ? Number.parseInt(index, 10) : undefined;
  const creationDate = extractElement(topicContent, 'CreationDate'); // required no-default in markup.xsd; leave undefined, don't fabricate
  const creationAuthor = extractElement(topicContent, 'CreationAuthor'); // same: required no-default, don't fabricate 'Unknown'
  const modifiedDate = extractElement(topicContent, 'ModifiedDate');
  const modifiedAuthor = extractElement(topicContent, 'ModifiedAuthor');
  const dueDate = extractElement(topicContent, 'DueDate');
  const assignedTo = extractElement(topicContent, 'AssignedTo');
  const stage = extractElement(topicContent, 'Stage');

  // Extract labels (tolerant of both BCF 2.1 and 3.0 markup.xsd shapes; see parseLabels)
  const labels = parseLabels(topicContent);

  // Extract BIM snippet
  const bimSnippet = extractBimSnippet(topicContent);

  // Extract document references
  const documentReferences = extractDocumentReferences(topicContent);

  // Extract related topics
  const relatedTopics: string[] = [];
  const relatedMatches = topicContent.matchAll(/<RelatedTopic\b([^>]*)\/?>/g);
  for (const match of relatedMatches) {
    const relatedGuid = extractAttr(match[1], 'Guid');
    if (relatedGuid) relatedTopics.push(relatedGuid);
  }

  // Parse comments
  const comments = parseComments(markupContent);

  // Parse viewpoints
  const viewpoints = await parseViewpoints(zip, topicFolder, markupContent, budget, versionId, warn, viewpointFiles, yielder);

  return {
    guid,
    title,
    description,
    topicType,
    topicStatus,
    priority,
    // Preserve integer parsing: accepting fractions makes re-export throw.
    // Guard malformed/overflowed tokens instead of storing NaN/Infinity (#3961).
    index: Number.isFinite(parsedIndex) ? parsedIndex : undefined,
    creationDate,
    creationAuthor,
    modifiedDate,
    modifiedAuthor,
    dueDate,
    assignedTo,
    stage,
    labels: labels.length > 0 ? labels : undefined,
    bimSnippet,
    documentReferences: documentReferences.length > 0 ? documentReferences : undefined,
    relatedTopics: relatedTopics.length > 0 ? relatedTopics : undefined,
    comments,
    viewpoints,
    header: header.length > 0 ? header : undefined,
  };
}
