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
import { attachKeptFiles } from './archive-kept.js';
import { extractElement, unescapeXml, parseLabels } from './xml-text.js';
import type {
  BCFProject,
  BCFTopic,
  BCFVersion,
  BCFExtensions,
} from './types.js';
import {
  discoverTopicMarkupPaths, findArchiveEntry, indexTopicFiles, normalizeEntrySeparators, resolveArchiveRoot,
} from './reader-archive-root.js';
import { createWarningReporter, reportVersionWarning, type ReportWarning } from './reader-warning.js';
import {
  MAX_BCF_ARCHIVE_BYTES,
  MAX_BCF_ENTRIES,
  MAX_BCF_EXPANDED_BYTES,
  assertArchiveWithinLimits,
  countRawZipRecords,
  readEntryCapped,
  type ExpansionBudget,
} from './reader-limits.js';
import {
  extractAttr,
  extractBimSnippet,
  extractDocumentReferences,
  parseComments,
  parseHeaderFiles,
} from './reader-markup.js';
import { parseMarkupViewpoints, parseViewpoints } from './reader-viewpoints.js';
import { isXsdInt } from './numeric.js';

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
  const rawRecords = countRawZipRecords(bytes);
  if (rawRecords > maxEntries) {
    throw new BCFResourceLimitError(`BCF archive rejected: ${rawRecords} raw records exceeds cap ${maxEntries}`);
  }

  const warn = createWarningReporter(limits?.onWarning);
  const zip = normalizeEntrySeparators(await loadBcfArchive(bytes), warn);
  assertArchiveWithinLimits(zip, maxEntries, maxExpandedBytes);
  const budget: ExpansionBudget = { used: 0, limit: maxExpandedBytes };
  const root = resolveArchiveRoot(zip);
  const usedEntries = new Set<string>();

  // Read version file
  const version = await readVersionFile(zip, budget, root, usedEntries, limits?.onWarning);

  // Read project file (optional)
  const { projectId, name, extensions } = await readProjectFile(zip, budget, root, usedEntries);

  // Read topics
  const { topics, topicOwners } = await readTopics(zip, budget, version.versionId, root, warn, usedEntries);

  const project: BCFProject = { version: version.versionId, projectId, name, topics, extensions };
  attachKeptFiles(project, zip, root, topicOwners, usedEntries, { maxEntries, maxExpandedBytes }, warn);
  return project;
}

/**
 * Read bcf.version file
 */
async function readVersionFile(
  zip: JSZip,
  budget: ExpansionBudget,
  root: string,
  usedEntries: Set<string>,
  onWarning?: (message: string, kind: 'skipped' | 'version') => void,
): Promise<BCFVersion> {
  const versionFile = findArchiveEntry(zip, `${root}bcf.version`);
  if (!versionFile) {
    throw new BCFArchiveFormatError('Invalid BCF file: missing bcf.version');
  }
  usedEntries.add(versionFile.name);

  const content = await readEntryCapped(versionFile, 'string', budget);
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
async function readProjectFile(zip: JSZip, budget: ExpansionBudget, root: string, usedEntries: Set<string>): Promise<{
  projectId?: string;
  name?: string;
  extensions?: BCFExtensions;
}> {
  const projectFile = findArchiveEntry(zip, `${root}project.bcfp`);
  if (!projectFile) {
    return {};
  }
  usedEntries.add(projectFile.name);

  const content = await readEntryCapped(projectFile, 'string', budget);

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
  zip: JSZip, budget: ExpansionBudget, versionId: '2.1' | '3.0', root: string, warn: ReportWarning, usedEntries: Set<string>,
): Promise<{ topics: Map<string, BCFTopic>; topicOwners: Map<string, BCFTopic | undefined> }> {
  const topics = new Map<string, BCFTopic>();
  const topicOwners = new Map<string, BCFTopic | undefined>();

  // Match at any depth so zipped project folders are read. Deduplicate on
  // parsed Guid below when two folders refer to the same topic (#3960).
  const topicFolders = discoverTopicMarkupPaths(zip, root, warn);
  const topicFiles = indexTopicFiles(zip, topicFolders.keys(), root, warn);

  // Parse each topic
  for (const [topicGuid, markupPath] of topicFolders) {
    usedEntries.add(markupPath);
    topicOwners.set(topicGuid, undefined);
    try {
      const files = topicFiles.get(topicGuid);
      const topic = await readTopic(
        zip, topicGuid, markupPath, files?.viewpoints ?? [], files?.entries, budget, versionId, warn, usedEntries,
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
        topicOwners.set(topicGuid, topic);
      }
    } catch (error) {
      if (error instanceof BCFResourceLimitError) throw error;
      warn(`Failed to parse topic ${topicGuid}:`, error);
    }
  }

  return { topics, topicOwners };
}

/**
 * Read a single topic from the BCF archive
 */
async function readTopic(
  zip: JSZip, topicFolder: string, markupPath: string, viewpointPaths: readonly string[],
  topicEntries: ReadonlyMap<string, JSZip.JSZipObject | null> | undefined,
  budget: ExpansionBudget, versionId: '2.1' | '3.0', warn: ReportWarning, usedEntries: Set<string>,
): Promise<BCFTopic | null> {
  const markupFile = zip.file(markupPath);
  if (!markupFile) {
    return null;
  }

  const markupContent = await readEntryCapped(markupFile, 'string', budget);

  // Parse Topic element. Attributes are captured generically (not anchored to
  // Guid being first) and pulled out with extractAttr, so a spec-legal file
  // that orders attributes differently from our own writer still parses.
  const topicMatch = markupContent.match(/<Topic\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/Topic>/);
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
  const viewpoints = await parseViewpoints(zip, topicFolder, viewpointPaths, markupContent, budget, versionId, warn, topicEntries, usedEntries);

  if (comments.some((comment) => comment.viewpointGuid !== undefined)) {
    const knownViewpoints = new Set(viewpoints.map((viewpoint) => viewpoint.guid.toLowerCase()));
    let declaredLoaded = false;
    for (const comment of comments) {
      if (!comment.viewpointGuid) continue;
      const target = comment.viewpointGuid.toLowerCase();
      if (knownViewpoints.has(target)) continue;
      if (!declaredLoaded) {
        declaredLoaded = true;
        for (const decl of parseMarkupViewpoints(markupContent)) {
          knownViewpoints.add(decl.guid.toLowerCase());
        }
        if (knownViewpoints.has(target)) continue;
      }
      warn(`Comment ${comment.guid} in ${topicFolder} references missing viewpoint ${comment.viewpointGuid}`);
    }
  }

  return {
    guid,
    title,
    description,
    topicType,
    topicStatus,
    priority,
    // Preserve integer parsing: accepting fractions makes re-export throw.
    // Drop malformed or over-32-bit tokens the writer could not store again (#3961, #15994).
    index: isXsdInt(parsedIndex) ? parsedIndex : undefined,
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
