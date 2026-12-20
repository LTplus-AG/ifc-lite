/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structural shape audit — walks the raw IDS XML DOM and verifies every
 * element/attribute against the IDS 1.0 XSD's element shapes.
 *
 * This is the precise contract upstream IDS-Audit-tool encodes in
 * `IdsXmlNode.cs` / `IdsRootElement.cs`: rather than running a generic
 * XSD validator, the auditor walks each known element and rejects
 * attributes/children that aren't part of that element's signature.
 *
 * The shapes encoded here mirror `Resources/XsdSchemas/ids.xsd`. When
 * upstream evolves the IDS schema, regenerate this table from the XSD.
 */

import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import {
  type ElementShape,
  SHAPE_IDS, SHAPE_INFO, SHAPE_SPECIFICATIONS, SHAPE_SPECIFICATION, SHAPE_APPLICABILITY,
  SHAPE_REQUIREMENTS, SHAPE_IDS_VALUE, SHAPE_SIMPLE_VALUE, SHAPE_XS_RESTRICTION, SHAPE_XS_FACET,
  XS_RESTRICTION_FACETS, shapeInRequirements, facetBaseShape, ids11FacetShape, IDS11_PARTOF_NESTED,
  type FacetContext,
} from './shapes.js';
import { XS_NS, checkShape, childElements } from './check-shape.js';


/**
 * Walks the parsed XML root and emits issues for any element/attribute
 * outside the IDS XSD's shape. Re-uses xmldom/native DOMParser for the
 * walk so we have access to the original element tree (the high-level
 * `IDSDocument` shape can't tell us about extra attributes/elements
 * stripped during parsing).
 */
export async function runStructuralAudit(
  xml: string | ArrayBuffer,
  /** IDS 1.1 PREVIEW: admit the 1.1 candidate shapes (see `ids11FacetShape`). */
  ids11 = false
): Promise<IDSAuditIssue[]> {
  const issues: IDSAuditIssue[] = [];
  const xmlString =
    typeof xml === 'string' ? xml : new TextDecoder().decode(xml);
  // BOM strip — same fix as parser.
  const bomStripped =
    xmlString.charCodeAt(0) === 0xfeff ? xmlString.slice(1) : xmlString;
  const parser = await getParser();
  let doc: Document;
  try {
    doc = parser.parseFromString(bomStripped, 'text/xml');
  } catch {
    // Parse failure already surfaced by the permissive parser.
    return issues;
  }
  const root = doc.documentElement;
  if (!root || (root.localName ?? '').toLowerCase() !== 'ids') return issues;

  walkIds(root, issues, ids11);
  return issues;
}

type DOMParserCtor = new () => {
  parseFromString(input: string, mime: string): Document;
};
let parserPromise:
  | Promise<{
      parseFromString: (input: string, mime: string) => Document;
    }>
  | undefined;
function getParser(): Promise<{
  parseFromString: (input: string, mime: string) => Document;
}> {
  if (parserPromise) return parserPromise;
  parserPromise = (async () => {
    const browserCtor = (
      globalThis as { DOMParser?: DOMParserCtor }
    ).DOMParser;
    if (typeof browserCtor === 'function') return new browserCtor();
    // Hide the dynamic import behind a runtime-computed specifier so
    // browser bundlers don't pull xmldom into the client bundle.
    const moduleName = '@xmldom/xmldom';
    const xmldom = (await import(/* @vite-ignore */ moduleName)) as {
      DOMParser: DOMParserCtor;
    };
    return new xmldom.DOMParser();
  })();
  return parserPromise;
}

function walkIds(el: Element, issues: IDSAuditIssue[], ids11: boolean): void {
  checkShape(el, SHAPE_IDS, 'ids', issues);
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    if (ln === 'info') walkInfo(child, 'ids.info', issues);
    else if (ln === 'specifications')
      walkSpecifications(child, 'ids.specifications', issues, ids11);
  }
}

function walkInfo(
  el: Element,
  path: string,
  issues: IDSAuditIssue[]
): void {
  checkShape(el, SHAPE_INFO, path, issues);
  // Info children are leaf text nodes; don't recurse.
}

function walkSpecifications(
  el: Element,
  path: string,
  issues: IDSAuditIssue[],
  ids11: boolean
): void {
  checkShape(el, SHAPE_SPECIFICATIONS, path, issues);
  let i = 0;
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    if (ln === 'specification')
      walkSpecification(child, `${path}.specification[${i++}]`, issues, ids11);
  }
}

function walkSpecification(
  el: Element,
  path: string,
  issues: IDSAuditIssue[],
  ids11: boolean
): void {
  checkShape(el, SHAPE_SPECIFICATION, path, issues);
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    if (ln === 'applicability')
      walkFacetContainer(child, `${path}.applicability`, false, issues, ids11);
    else if (ln === 'requirements')
      walkFacetContainer(child, `${path}.requirements`, true, issues, ids11);
  }
}

function walkFacetContainer(
  el: Element,
  path: string,
  isRequirements: boolean,
  issues: IDSAuditIssue[],
  ids11: boolean
): void {
  checkShape(
    el,
    isRequirements ? SHAPE_REQUIREMENTS : SHAPE_APPLICABILITY,
    path,
    issues
  );
  let i = 0;
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    walkFacet(child, ln, `${path}.facets[${i++}]`, isRequirements ? 'requirement' : 'applicability', issues, ids11);
  }
}

function walkFacet(
  el: Element,
  tag: string,
  path: string,
  context: FacetContext,
  issues: IDSAuditIssue[],
  ids11: boolean
): void {
  let shape: ElementShape;
  if (ids11) shape = ids11FacetShape(tag, context);
  else shape = context === 'requirement' ? shapeInRequirements(tag) : facetBaseShape(tag);
  checkShape(el, shape, path, issues);
  if (ids11 && tag === 'partof') checkPartOfEntityCount(el, path, issues);
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    walkIdsValueOrFacet(child, ln, `${path}.${ln}`, tag === 'partof', issues, ids11);
  }
}

/**
 * IDS 1.1 PREVIEW: #380 turns partOf's `xs:sequence` into an unbounded
 * `xs:choice`, which no longer pins the related entity to one. #379 says
 * "at least one entity"; the conservative reading taken here is exactly one,
 * because several conjunctive entity facets on one related element are
 * never satisfiable for distinct classes.
 */
function checkPartOfEntityCount(el: Element, path: string, issues: IDSAuditIssue[]): void {
  const entities = childElements(el).filter((c) => (c.localName ?? '').toLowerCase() === 'entity').length;
  if (entities === 1) return;
  const detail = { key: 'partOfEntityCount', element: 'partOf', entities };
  issues.push({
    severity: 'error',
    code: 'E_XSD_STRUCTURE',
    message: formatAuditMessage('partOfEntityCount', detail),
    path,
    detail,
  });
}

function walkIdsValueOrFacet(
  el: Element,
  tag: string,
  path: string,
  inPartOf: boolean,
  issues: IDSAuditIssue[],
  ids11: boolean
): void {
  if (ids11 && inPartOf && (IDS11_PARTOF_NESTED as readonly string[]).includes(tag)) {
    walkFacet(el, tag, path, 'nested', issues, ids11);
    return;
  }
  switch (tag) {
    case 'entity':
      // `partOf > entity` is a nested entity facet (applicability shape).
      walkFacet(el, 'entity', path, 'nested', issues, false);
      return;
    case 'name':
    case 'value':
    case 'baseName':
    case 'propertySet':
    case 'system':
    case 'predefinedType':
      walkIdsValue(el, path, issues);
      return;
    default:
      // Unknown child of a facet — already flagged by the parent's checkShape.
      return;
  }
}

function walkIdsValue(
  el: Element,
  path: string,
  issues: IDSAuditIssue[]
): void {
  checkShape(el, SHAPE_IDS_VALUE, path, issues);
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    if (ln === 'simpleValue') {
      checkShape(child, SHAPE_SIMPLE_VALUE, `${path}.simpleValue`, issues);
    } else if (
      ln === 'restriction' &&
      (child.namespaceURI === XS_NS || child.namespaceURI === null)
    ) {
      walkXsRestriction(child, `${path}.restriction`, issues);
    }
  }
}

function walkXsRestriction(
  el: Element,
  path: string,
  issues: IDSAuditIssue[]
): void {
  checkShape(el, SHAPE_XS_RESTRICTION, path, issues);
  for (const child of childElements(el)) {
    const ln = (child.localName ?? '').toLowerCase();
    if (XS_RESTRICTION_FACETS.includes(ln)) {
      checkShape(child, SHAPE_XS_FACET, `${path}.${ln}`, issues);
    }
  }
}
