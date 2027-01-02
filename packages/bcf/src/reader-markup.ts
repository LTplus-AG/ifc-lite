/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * XML parsers for `markup.bcf` sections (header files, BIM snippets,
 * document references, comments, and generic attribute extraction).
 */

import { extractElement, parseXsBoolean, unescapeXml } from './xml-text.js';
import type {
  BCFBimSnippet,
  BCFComment,
  BCFDocumentReference,
  BCFHeaderFile,
} from './types.js';

/**
 * Parse the markup `<Header>` block into source-file references.
 *
 * Tolerant of both BCF versions: 2.1 nests `<File>` directly under `<Header>`
 * and 3.0 wraps them in `<Files>`, so we match every `<File>` inside the header
 * regardless of the wrapper.
 */
export function parseHeaderFiles(markupContent: string): BCFHeaderFile[] {
  const headerMatch = markupContent.match(/<Header>([\s\S]*?)<\/Header>/);
  if (!headerMatch) return [];

  const files: BCFHeaderFile[] = [];
  const fileMatches = headerMatch[1].matchAll(/<File\b([^>]*?)(?:\/>|>([\s\S]*?)<\/File>)/g);
  for (const match of fileMatches) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';

    const ifcProject = attrs.match(/IfcProject="([^"]*)"/)?.[1];
    const ifcSpatial = attrs.match(/IfcSpatialStructureElement="([^"]*)"/)?.[1];
    // BCF 2.1 spells this `isExternal`, 3.0 `IsExternal`; accept either casing
    // and the xs:boolean `1`/`0` forms. Blank is absent, per parseXsBoolean.
    const isExternalRaw = attrs.match(/\b[Ii]sExternal="([^"]*)"/)?.[1];

    files.push({
      ifcProject: ifcProject || undefined,
      ifcSpatialStructureElement: ifcSpatial || undefined,
      isExternal: isExternalRaw?.trim() ? parseXsBoolean(isExternalRaw, { ifUnrecognized: false }) : undefined,
      filename: extractElement(body, 'Filename'),
      date: extractElement(body, 'Date'),
      reference: extractElement(body, 'Reference'),
    });
  }

  return files;
}

/**
 * Extract an attribute's value from a captured opening-tag attribute string.
 *
 * XML attribute order is not semantically significant, so every caller that
 * needs an attribute off an opening tag must first capture the tag's whole
 * attribute list generically (including any quoted `>`) and then pull individual
 * attributes out of that captured string with this helper, rather than
 * anchoring a single regex to one specific attribute position (e.g.
 * `<Tag\s+Guid="..."`). The latter shape only matches when a foreign tool
 * happens to write that attribute first, which our own writer.ts always does
 * -- so a self round-trip can never catch the fragility (see reader.test.ts's
 * "interop: attribute order independence" suite).
 */
export function extractAttr(attrsString: string, attrName: string): string | undefined {
  // Consume entire quoted values so text like Guid="..." inside another
  // attribute cannot be mistaken for a sibling. Decode only after tokenizing.
  const attrs = /(?:^|\s)([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of attrsString.matchAll(attrs)) {
    if (match[1] === attrName) return unescapeXml(match[2] ?? match[3]);
  }
  return undefined;
}

/**
 * Extract BIM snippet from topic content
 */
export function extractBimSnippet(content: string): BCFBimSnippet | undefined {
  // Attributes are captured generically and pulled out with extractAttr rather
  // than anchoring SnippetType to first position: our own writer always emits
  // it first, so an anchored regex round-trips our files and silently drops the
  // entire snippet from a foreign tool's file that orders the two attributes
  // the other way (see extractAttr's note on attribute order).
  // A literal > inside either kind of quoted value does not end the tag.
  const match = content.match(/<BimSnippet\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/BimSnippet>/);
  if (!match) return undefined;

  const snippetType = extractAttr(match[1], 'SnippetType');
  if (!snippetType) return undefined;

  // BCF 2.1 spells this `isExternal`, 3.0 `IsExternal` (same rename as the
  // Header `<File>` site above); accept either casing and `1`/`0`. Unlike
  // that site, `isExternal` here is a required boolean, so absent and blank
  // both resolve to `false`, not `undefined`.
  const isExternalRaw = extractAttr(match[1], 'isExternal') ?? extractAttr(match[1], 'IsExternal');
  const reference = extractElement(match[2], 'Reference');
  const referenceSchema = extractElement(match[2], 'ReferenceSchema');

  return {
    snippetType,
    isExternal: isExternalRaw?.trim() ? parseXsBoolean(isExternalRaw, { ifUnrecognized: false }) : false,
    reference: reference || '',
    referenceSchema,
  };
}

/**
 * Extract document references from topic content
 *
 * BCF 2.1's `<DocumentReference>` carries `<ReferencedDocument>` plus an
 * `isExternal` flag; BCF 3.0 replaced that with `<DocumentGuid>` (internal,
 * into project.bcfp's Documents) or `<Url>` (external), and dropped
 * `isExternal` entirely (buildingSMART/BCF-XML markup.xsd). Parse whichever
 * shape is present rather than assuming 2.1, so a 3.0 file's document
 * references aren't silently dropped.
 */
export function extractDocumentReferences(content: string): BCFDocumentReference[] {
  const refs: BCFDocumentReference[] = [];
  // `(?![A-Za-z])` keeps 3.0's <DocumentReferences> CONTAINER from matching as
  // if it were an entry: without it the container's opening tag pairs with the
  // first entry's closing tag, and the first reference is only parsed
  // correctly by accident of that overlap.
  const matches = content.matchAll(/<DocumentReference(?![A-Za-z])[^>]*>([\s\S]*?)<\/DocumentReference>/g);

  for (const match of matches) {
    const guidMatch = match[0].match(/Guid="([^"]+)"/);
    // xs:boolean's lexical space is {true, false, 1, 0}; see isExternal above.
    // Blank is absent, per parseXsBoolean (same as the header <File> site).
    const isExternalRaw = match[0].match(/\bisExternal="([^"]*)"/)?.[1];
    const referencedDoc = extractElement(match[1], 'ReferencedDocument');
    const documentGuid = extractElement(match[1], 'DocumentGuid');
    const url = extractElement(match[1], 'Url');
    const description = extractElement(match[1], 'Description');

    if (referencedDoc || documentGuid || url) {
      refs.push({
        guid: guidMatch?.[1],
        isExternal: isExternalRaw?.trim() ? parseXsBoolean(isExternalRaw, { ifUnrecognized: false }) : undefined,
        referencedDocument: referencedDoc,
        documentGuid,
        url,
        description,
      });
    }
  }

  return refs;
}

/**
 * Parse comments from markup.bcf
 *
 * The outer `<Comment Guid="...">` wrapper contains a nested `<Comment>text</Comment>`
 * field with the SAME tag name (see writer.ts writeMarkupFile). A naive non-greedy
 * `[\s\S]*?<\/Comment>` stops at the first `</Comment>` it sees, which is the inner
 * field's closer, not the wrapper's -- truncating every comment to an empty string.
 *
 * Rather than guess what token follows a comment (which varies by BCF version and
 * vendor: `<Viewpoints>` in 2.1 schema order, `</Comments>` in 3.0, `</Markup>`, or
 * a vendor-extension element), we slice each wrapper's span from its own opening tag
 * to the NEXT wrapper opening (or end of content) and take the last `</Comment>` in
 * that span as the wrapper's real closer. That is robust across BCF 2.1/3.0 and
 * tolerates unknown sibling elements, so no comment is silently dropped.
 */
export function parseComments(markupContent: string): BCFComment[] {
  const comments: BCFComment[] = [];

  // Collect every top-level comment-wrapper opening tag and where its body starts.
  // Attributes are captured generically and pulled out with extractAttr so a
  // Guid that isn't the tag's first attribute still matches (see extractAttr).
  const openRe = /<Comment\b([^>]*)>/g;
  const opens: { guid: string; tagStart: number; bodyStart: number }[] = [];
  for (let m = openRe.exec(markupContent); m; m = openRe.exec(markupContent)) {
    const guid = extractAttr(m[1], 'Guid');
    if (!guid) continue;
    opens.push({ guid, tagStart: m.index, bodyStart: m.index + m[0].length });
  }

  for (let i = 0; i < opens.length; i++) {
    const spanEnd = i + 1 < opens.length ? opens[i + 1].tagStart : markupContent.length;
    const span = markupContent.slice(opens[i].bodyStart, spanEnd);
    // The wrapper's own closer is the last </Comment> before the next wrapper/end;
    // the nested text field's closer comes earlier. (</Comments> does not match
    // </Comment> because of the trailing 's', so the 3.0 container is not confused
    // for a wrapper close.)
    const close = span.lastIndexOf('</Comment>');
    if (close < 0) continue; // malformed: no wrapper closer, skip rather than throw
    const content = span.slice(0, close);

    const date = extractElement(content, 'Date'); // don't fabricate; see CreationDate above
    const author = extractElement(content, 'Author'); // same: required no-default, don't fabricate 'Unknown'
    const comment = extractElement(content, 'Comment') || '';
    const modifiedDate = extractElement(content, 'ModifiedDate');
    const modifiedAuthor = extractElement(content, 'ModifiedAuthor');

    // Extract viewpoint reference
    const viewpointMatch = content.match(/<Viewpoint\b([^>]*)\/?>/);
    const viewpointGuid = viewpointMatch ? extractAttr(viewpointMatch[1], 'Guid') : undefined;

    comments.push({
      guid: opens[i].guid,
      date,
      author,
      comment,
      viewpointGuid,
      modifiedDate,
      modifiedAuthor,
    });
  }

  return comments;
}
