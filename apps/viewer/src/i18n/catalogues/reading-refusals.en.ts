/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read: selector text, document files, CSV rows (#14911). */
export const readingRefusalsEn = {
  // Several reasons in one sentence
  'readingRefusal.list': '{first}; {rest}',
  'readingRefusal.more': 'and {count} more',
  // Parts of a selector that make no filter rule (`lib/search/selector-to-rules.ts`)
  'readingRefusal.selector.group': 'group {index} of {total}: {reason}',
  'readingRefusal.selector.class': '{text}: not an entity name in IFC2X3, IFC4 or IFC4X3',
  'readingRefusal.selector.classAndId': '{text}: a class and a GlobalId here both add elements rather than narrow (IfcOpenShell unions additive facets), so this cannot be expressed as one AND filter — run the class and the GlobalId as two separate filters',
  'readingRefusal.selector.unexpected': '{text}: unexpected filter here',
  'readingRefusal.selector.query': '{text}: "query:" value queries are deliberately out of scope — see docs/guide/selector-syntax.md',
  'readingRefusal.selector.globalId': '{text}: "GlobalId" takes only "=" or "!=" against a literal id, use a bare GlobalId term instead (#4094)',
  'readingRefusal.selector.attributeNull': '{text}: an attribute cannot be compared to NULL',
  'readingRefusal.selector.keywordNull': '{text}: "{keyword}=" cannot be compared to NULL',
  'readingRefusal.selector.nullOp': '{text}: NULL can only be compared with "=" or "!="',
  'readingRefusal.selector.predefinedTypeOp': '{text}: PredefinedType takes only "=" and "!="',
  'readingRefusal.selector.predefinedTypeRegex': '{text}: PredefinedType cannot be matched by a regular expression',
  'readingRefusal.selector.locationValue': '{text}: "location=" takes a plain storey name, not a regular expression or NULL',
  'readingRefusal.selector.locationOp': '{text}: "location=" takes only "=" and "!="',
  'readingRefusal.selector.regex': '{text}: /{pattern}/ is not a valid regular expression: {detail}',
  'readingRefusal.selector.quantity': '{text}: a Qto_ set is read from the quantity table, so it takes a numeric comparison against a number — not NULL, not "*=", not text',
  'readingRefusal.selector.opRegex': '{text}: "{op}" is not supported against a regular expression here',
  'readingRefusal.selector.opValue': '{text}: "{op}" is not supported against this value here',
  // Document files and the images in a document (`lib/document/document-file.ts`)
  'readingRefusal.document.notJson': 'The file does not contain valid JSON.',
  'readingRefusal.document.newer': 'The document was saved by a newer version of IFClite (document version {version}). This viewer reads versions up to {known}.',
  'readingRefusal.document.notDocument': 'This is not a document file.',
  'readingRefusal.document.entries': 'Some entries of the document are missing or not valid: {paths}',
  'readingRefusal.document.receipt': 'The record of the AI generation in the document is not valid.',
  'readingRefusal.document.unreadable': 'Could not read {name}',
  'readingRefusal.document.templateSize': 'Document template exceeds 10 MiB',
  'readingRefusal.document.imageType': 'Only PNG and JPEG images can be placed in a document',
  'readingRefusal.document.imageSize': 'Image is {size} MB; the limit is 1 MB so the document file stays shareable',
  // A CSV import that stopped (`components/viewer/import-csv-draft.ts`)
  'readingRefusal.csv.denied': 'Nothing was imported: editing is not allowed in your current role.',
  'readingRefusal.csv.stopped': 'The import stopped before all rows were written: {reason}',
  'readingRefusal.csv.undo': 'The imported values were written, but they could not be added to the undo history: {reason}',
} as const;
