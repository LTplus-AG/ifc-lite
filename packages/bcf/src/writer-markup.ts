/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF `markup.bcf` XML serialization and snapshot resolution helpers.
 */

import type { BCFTopic, BCFViewpoint } from './types.js';
import {
  writeHeader,
  writeBimSnippet,
  writeDocumentReference,
} from './writer-markup-elements.js';
import { xsdInt } from './numeric.js';
import { escapeXml } from './xml-text.js';
import {
  XML_WHITESPACE_ONLY,
  xsdDateTime,
  xsdOptionalDateTime,
  xsdRequiredString,
} from './xsd-required-string.js';
import { bcfGuid } from './xsd-guid.js';
import type { ViewpointFileName } from './writer-viewpoint-filename.js';
import type { BcfArchive } from './writer-archive.js';

/**
 * Derive the snapshot file extension from the viewpoint's data-URL prefix.
 *
 * `snapshotData` carries no MIME type, so it defaults to PNG. Only the
 * `data:image/...` snapshot URL can be reliably format-detected.
 */
export function snapshotExt(viewpoint: BCFViewpoint): 'png' | 'jpg' {
  const match = viewpoint.snapshot?.match(/^data:image\/(png|jpe?g)/i);
  if (match) {
    return match[1].toLowerCase().startsWith('jp') ? 'jpg' : 'png';
  }
  return 'png';
}

/**
 * True when a BCF 3.0 viewpoint carries a writable snapshot and no
 * visualization-info payload (no camera, components, lines, clipping planes,
 * or bitmaps). BCF 3.0 `markup.xsd` allows omitting `<Viewpoint>`
 * (`Viewpoint minOccurs="0"`), avoiding a camera-less `.bcfv` file that
 * BCF 3.0 `visinfo.xsd` rejects, while BCF 2.1 keeps writing `.bcfv`.
 */
export function isSnapshotOnlyViewpoint(
  viewpoint: BCFViewpoint,
  snapshot: Uint8Array | undefined,
  version: '2.1' | '3.0',
): boolean {
  return (
    version === '3.0' &&
    snapshot !== undefined &&
    !viewpoint.perspectiveCamera &&
    !viewpoint.orthogonalCamera &&
    !viewpoint.components &&
    !(viewpoint.lines && viewpoint.lines.length > 0) &&
    !(viewpoint.clippingPlanes && viewpoint.clippingPlanes.length > 0) &&
    !(viewpoint.bitmaps && viewpoint.bitmaps.length > 0)
  );
}

/**
 * Resolve a viewpoint's snapshot to the exact bytes/string that will be
 * written to the archive, or `undefined` when there is nothing writable --
 * computed once, up front, so both the markup `<Snapshot>` reference and the
 * zip entry are driven off this single result and can never disagree (#3962).
 *
 * A malformed `data:` URL still only drops that one viewpoint's snapshot
 * rather than aborting the whole export, matching this file's existing
 * "skip the one bad piece, keep going" policy -- but unlike before, the
 * warning below now corresponds to an omitted markup reference too, not just
 * an omitted file.
 */
export function resolveSnapshotBytes(viewpoint: BCFViewpoint): Uint8Array | undefined {
  if (viewpoint.snapshotData) {
    return viewpoint.snapshotData;
  }
  if (viewpoint.snapshot && viewpoint.snapshot.startsWith('data:')) {
    const base64Data = viewpoint.snapshot.split(',')[1];
    if (!base64Data) return undefined;
    try {
      const binaryString = atob(base64Data);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return bytes;
    } catch (e) {
      console.warn(
        `[BCF] Skipping malformed snapshot data URL for viewpoint "${viewpoint.guid}": ` +
          `omitting both its <Snapshot> markup reference and its archive entry`,
        e,
      );
      return undefined;
    }
  }
  return undefined;
}

/** Write markup.bcf -- buildingSMART standard format. */
export function writeMarkupFile(
  zip: BcfArchive, folderName: string,
  topic: BCFTopic,
  version: '2.1' | '3.0',
  viewpointFileNames: ViewpointFileName[],
  snapshotBytes: (Uint8Array | undefined)[],
): void {
  // BCF 3.0's markup.xsd tightens `Topic/@TopicType` and `Topic/@TopicStatus`
  // from optional (2.1) to `use="required"`. Omitting the attribute -
  // which is what 2.1 output does when the value is unset - produces
  // markup.bcf that fails 3.0 schema validation in every downstream tool.
  // We refuse to invent a value (e.g. defaulting to "Open") because that
  // would assert a topic status the user never chose; instead we fail the
  // write so the caller supplies one.
  if (version === '3.0') {
    if (!topic.topicType || XML_WHITESPACE_ONLY.test(topic.topicType)) {
      throw new Error(
        `BCF 3.0 requires Topic/@TopicType (topic "${topic.guid}" has none). ` +
          `Set topic.topicType before writing a 3.0 file.`
      );
    }
    if (!topic.topicStatus || XML_WHITESPACE_ONLY.test(topic.topicStatus)) {
      throw new Error(
        `BCF 3.0 requires Topic/@TopicStatus (topic "${topic.guid}" has none). ` +
          `Set topic.topicStatus before writing a 3.0 file.`
      );
    }
  }

  let content = `<?xml version="1.0" encoding="UTF-8"?>
<Markup xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">`;

  // Header (source IFC files) precedes Topic per the BCF markup schema sequence.
  if (topic.header && topic.header.length > 0) {
    content += writeHeader(topic.header, version);
  }

  content += `
  <Topic Guid="${escapeXml(bcfGuid(topic.guid, version))}"${topic.topicType ? ` TopicType="${escapeXml(topic.topicType)}"` : ''}${topic.topicStatus ? ` TopicStatus="${escapeXml(topic.topicStatus)}"` : ''}>
    <Title>${escapeXml(topic.title)}</Title>`;

  // Order below (Title, Priority, Index, Labels, CreationDate,
  // CreationAuthor, ModifiedDate, ModifiedAuthor, DueDate, AssignedTo,
  // Stage, Description, BimSnippet, ...) follows the Topic xs:sequence in
  // BOTH buildingSMART/BCF-XML markup.xsd release_2_1 and release_3_0 --
  // confirmed identical there and against release_3_0's own conformance
  // fixture (Test Cases/v3.0/Visualization/Perspective camera/markup.bcf,
  // which reads ModifiedAuthor then Description then DocumentReferences).
  // Description and Labels were previously written out of this order
  // (Description right after Title; Labels after Stage). Both Priority,
  // Index, Labels, and Stage are optional and can be omitted, but
  // CreationDate/CreationAuthor below are always emitted, so xs:sequence
  // made the output schema-invalid whenever topic.description was set or
  // topic.labels was non-empty -- not "regardless of content": an absent
  // Description or empty Labels never appeared at all, so there was nothing
  // to be out of order.
  if (topic.priority) {
    content += `\n    <Priority>${escapeXml(topic.priority)}</Priority>`;
  }

  if (topic.index !== undefined) {
    // `Index` is the writer's only xs:int; see xsdInt for what that excludes.
    content += `\n    <Index>${xsdInt(topic.index, 'Topic/Index', `topic "${topic.guid}"`)}</Index>`;
  }

  // Check the serialized text because escapeXml removes illegal XML characters.
  // BCF 3.0 labels are optional NonEmptyOrBlankString values.
  const escapedLabels = (topic.labels ?? []).map(escapeXml);
  const labels = version === '3.0'
    ? escapedLabels.filter((label) => !XML_WHITESPACE_ONLY.test(label))
    : escapedLabels;
  if (labels.length > 0) {
    // 3.0 groups `<Label>` children inside one `<Labels>` container.
    // 2.1 repeats `<Labels>` for each entry.
    if (version === '3.0') {
      content += `\n    <Labels>`;
      for (const label of labels) {
        content += `\n      <Label>${label}</Label>`;
      }
      content += `\n    </Labels>`;
    } else {
      for (const label of labels) {
        content += `\n    <Labels>${label}</Labels>`;
      }
    }
  }

  content += `\n    <CreationDate>${xsdDateTime(topic.creationDate, 'Topic/CreationDate', `topic "${topic.guid}"`)}</CreationDate>`;
  content += `\n    <CreationAuthor>${xsdRequiredString(topic.creationAuthor, 'Topic/CreationAuthor', `topic "${topic.guid}"`, version)}</CreationAuthor>`;

  const topicModifiedDate = xsdOptionalDateTime(topic.modifiedDate);
  if (topicModifiedDate) {
    content += `\n    <ModifiedDate>${topicModifiedDate}</ModifiedDate>`;
    // BCF spec requires ModifiedAuthor when ModifiedDate is present
    const modifiedAuthor = topic.modifiedAuthor || topic.creationAuthor;
    content += `\n    <ModifiedAuthor>${xsdRequiredString(modifiedAuthor, 'Topic/ModifiedAuthor', `topic "${topic.guid}"`, version)}</ModifiedAuthor>`;
  }

  const dueDate = xsdOptionalDateTime(topic.dueDate);
  if (dueDate) {
    content += `\n    <DueDate>${dueDate}</DueDate>`;
  }

  if (topic.assignedTo) {
    content += `\n    <AssignedTo>${escapeXml(topic.assignedTo)}</AssignedTo>`;
  }

  if (topic.stage) {
    content += `\n    <Stage>${escapeXml(topic.stage)}</Stage>`;
  }

  if (topic.description) {
    content += `\n    <Description>${escapeXml(topic.description)}</Description>`;
  }

  // ReferenceSchema is required inside BimSnippet by the BCF XSD; only emit the
  // snippet when it is complete so we never write schema-invalid markup. (The
  // type marks referenceSchema optional, but a snippet without it is unusable.)
  if (topic.bimSnippet?.referenceSchema) {
    content += writeBimSnippet(topic.bimSnippet, version);
  }

  if (topic.documentReferences && topic.documentReferences.length > 0) {
    // Containment differs too: 3.0 groups the entries under a single
    // <DocumentReferences> element, while 2.1 repeats <DocumentReference>
    // directly under <Topic> (buildingSMART/BCF-XML markup.xsd, Topic).
    if (version === '3.0') content += `\n    <DocumentReferences>`;
    for (let i = 0; i < topic.documentReferences.length; i++) {
      content += writeDocumentReference(topic.documentReferences[i], version, topic.guid, i);
    }
    if (version === '3.0') content += `\n    </DocumentReferences>`;
  }

  if (topic.relatedTopics && topic.relatedTopics.length > 0) {
    // Same containment split as DocumentReferences/Comments/Viewpoints
    // elsewhere in this function: 3.0's markup.xsd groups entries under one
    // <RelatedTopics> element, while 2.1 repeats <RelatedTopic> directly
    // under <Topic>.
    if (version === '3.0') content += `\n    <RelatedTopics>`;
    for (const relatedGuid of topic.relatedTopics) {
      content += `\n    <RelatedTopic Guid="${escapeXml(bcfGuid(relatedGuid, version))}"/>`;
    }
    if (version === '3.0') content += `\n    </RelatedTopics>`;
  }

  // Render each <Comment Guid="..."> wrapper. Shared by both versions --
  // the wrapper's own shape doesn't change, only where it's placed (see
  // below).
  const commentXml = (indent: string) =>
    topic.comments
      .map((comment) => {
        let c = `\n${indent}<Comment Guid="${escapeXml(bcfGuid(comment.guid, version))}">`;
        c += `\n${indent}  <Date>${xsdDateTime(comment.date, 'Comment/Date', `comment "${comment.guid}"`)}</Date>`;
        c += `\n${indent}  <Author>${xsdRequiredString(comment.author, 'Comment/Author', `comment "${comment.guid}"`, version)}</Author>`;
        // 3.0 allows the text element to be absent. 2.1 requires it.
        const text = escapeXml(comment.comment);
        if (version === '2.1' || !XML_WHITESPACE_ONLY.test(text)) {
          c += `\n${indent}  <Comment>${text}</Comment>`;
        }
        if (comment.viewpointGuid) {
          c += `\n${indent}  <Viewpoint Guid="${escapeXml(bcfGuid(comment.viewpointGuid, version))}"/>`;
        }
        const commentModifiedDate = xsdOptionalDateTime(comment.modifiedDate);
        if (commentModifiedDate) {
          c += `\n${indent}  <ModifiedDate>${commentModifiedDate}</ModifiedDate>`;
        }
        if (comment.modifiedAuthor) {
          c += `\n${indent}  <ModifiedAuthor>${escapeXml(comment.modifiedAuthor)}</ModifiedAuthor>`;
        }
        c += `\n${indent}</Comment>`;
        return c;
      })
      .join('');

  // Render each viewpoint reference. BCF 2.1 names the per-entry element
  // <Viewpoints Guid="..."> (the wrapper IS the entry, repeated); BCF 3.0
  // renamed the entry to singular <ViewPoint Guid="..."> (capital P) nested
  // inside one shared <Viewpoints> wrapper (buildingSMART/BCF-XML
  // markup.xsd, release_3_0 Topic.Viewpoints/ViewPoint -- confirmed against
  // Test Cases/v3.0/Visualization/Perspective camera/unzipped/.../markup.bcf,
  // which reads `<Viewpoints><ViewPoint Guid="f99eb1ed-...">`).
  const viewpointEntryTag = version === '3.0' ? 'ViewPoint' : 'Viewpoints';
  const viewpointXml = (indent: string) =>
    topic.viewpoints
      .map((viewpoint, i) => {
        // Shared viewpointFileName() result (#3612) -- the SAME one
        // writeViewpointFiles uses, so the two can never disagree. The real
        // GUID is still written verbatim as the Guid attribute below.
        const filename = viewpointFileNames[i].viewpointFile;
        const snapshotName = `${viewpointFileNames[i].snapshotBase}.${snapshotExt(viewpoint)}`;

        const snapshotOnly = isSnapshotOnlyViewpoint(viewpoint, snapshotBytes[i], version);
        let v = `\n${indent}<${viewpointEntryTag} Guid="${escapeXml(bcfGuid(viewpoint.guid, version))}">`;
        if (!snapshotOnly) {
          v += `\n${indent}  <Viewpoint>${filename}</Viewpoint>`;
        }
        // Driven off the ALREADY-resolved snapshot bytes (see
        // writeTopicFolder), not off `viewpoint.snapshot`/`snapshotData`'s
        // mere presence -- so this reference is only emitted when the entry
        // it names is actually going into the archive (#3962).
        if (snapshotBytes[i] !== undefined) {
          v += `\n${indent}  <Snapshot>${snapshotName}</Snapshot>`;
        }
        v += `\n${indent}</${viewpointEntryTag}>`;
        return v;
      })
      .join('');

  if (version === '3.0') {
    // BCF 3.0's markup.xsd moves Comments and Viewpoints INSIDE <Topic>
    // (wrapped in their own plural containers), after RelatedTopics -- unlike
    // 2.1, where they are top-level <Markup> siblings following </Topic>.
    // Writing them as 2.1-shaped top-level siblings at version 3.0 produces
    // markup a strict 3.0 consumer rejects outright (Comments/Viewpoints
    // would not even be children of Topic, let alone in schema order).
    if (topic.comments.length > 0) {
      content += `\n    <Comments>${commentXml('      ')}\n    </Comments>`;
    }
    if (topic.viewpoints.length > 0) {
      content += `\n    <Viewpoints>${viewpointXml('      ')}\n    </Viewpoints>`;
    }
    content += `\n  </Topic>`;
  } else {
    content += `\n  </Topic>`;
    // 2.1's Markup sequence is Header, Topic, Comment*, Viewpoints*
    // (buildingSMART/BCF-XML release_2_1 markup.xsd) -- Comment precedes
    // Viewpoints, the reverse of the order written here previously.
    content += commentXml('  ');
    content += viewpointXml('  ');
  }

  content += `\n</Markup>`;

  zip.file(`${folderName}/markup.bcf`, content);
}
