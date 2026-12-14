/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS XML Parser
 * Parses buildingSMART IDS 1.0 XML files
 */

import type {
  IDSDocument,
  IDSSpecification,
  IDSApplicability,
  IDSRequirement,
  IFCVersion,
  RequirementOptionality,
} from '../types.js';

import { schemaFromIdentifier } from '@ifc-lite/parser';
import {
  getChildElement,
  getChildElements,
  uriOf,
} from './dom.js';
import { markNameAuthored } from './authored-values.js';
import { parseInfo } from './parse-info.js';
import { parseFacets, parseFacet } from './parse-facet.js';
import { IDSParseError } from './parse-error.js';
import { applyIds11Preview } from '../preview/parse-ids11.js';
import type { IDSPreviewFlags } from '../preview/types.js';

export { IDSParseError } from './parse-error.js';

// Browsers and test envs have `DOMParser`. Plain Node loads @xmldom/xmldom on
// the first parse that needs it, through `process.getBuiltinModule`, so workerd
// can import this module and no bundler sees the Node-only package.
type DOMParserCtor = new () => { parseFromString(input: string, mime: string): Document };

type NodeProcess = {
  versions?: { node?: string };
  getBuiltinModule?: (id: 'node:module') => { createRequire(path: string): (id: string) => unknown } | undefined;
};

function hasDOMParser(value: unknown): value is { DOMParser: DOMParserCtor } {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'DOMParser') === 'function';
}

let nodeFallback: { parser: DOMParserCtor | null; failure?: string } | undefined;

function loadNodeFallback(): { parser: DOMParserCtor | null; failure?: string } {
  const nodeProcess = (globalThis as { process?: NodeProcess }).process;
  if (!nodeProcess?.versions?.node || typeof nodeProcess.getBuiltinModule !== 'function') {
    return { parser: null, failure: 'this runtime has no globalThis.DOMParser and is not Node.' };
  }
  try {
    const nodeModule = nodeProcess.getBuiltinModule('node:module');
    const xmldom = nodeModule?.createRequire(import.meta.url)('@xmldom/xmldom');
    if (hasDOMParser(xmldom)) return { parser: xmldom.DOMParser };
    return { parser: null, failure: '@xmldom/xmldom did not export a DOMParser.' };
  } catch (err) {
    return { parser: null, failure: `@xmldom/xmldom could not be loaded: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function resolveDOMParser(): { parser: DOMParserCtor | null; failure?: string } {
  if (hasDOMParser(globalThis)) return { parser: globalThis.DOMParser };
  nodeFallback ??= loadNodeFallback();
  return nodeFallback;
}

/** Options for `parseIDS`. `preview.ids11` also reads IDS 1.1 PREVIEW candidates (unstable). */
export interface ParseIDSOptions { preview?: IDSPreviewFlags }

/** Parse IDS XML content into an IDSDocument (IDS 1.0 unless `options.preview.ids11`). */
export function parseIDS(xmlContent: string | ArrayBuffer, options?: ParseIDSOptions): IDSDocument {
  let xmlString =
    typeof xmlContent === 'string'
      ? xmlContent
      : new TextDecoder().decode(xmlContent);
  // Strip a leading UTF-8 BOM if present — xmldom rejects it as
  // "unexpected content outside root element". Real-world IDS files
  // saved by Windows tooling commonly include the BOM.
  if (xmlString.charCodeAt(0) === 0xfeff) {
    xmlString = xmlString.slice(1);
  }

  const resolved = resolveDOMParser();
  if (!resolved.parser) {
    throw new IDSParseError(
      'No DOMParser implementation available',
      `Neither globalThis.DOMParser nor @xmldom/xmldom is available: ${resolved.failure ?? 'unknown reason'}`,
    );
  }
  const parser = new resolved.parser();

  // Browser DOMParser → returns a Document with a <parsererror> element on
  // malformed input. xmldom v0.9 → throws on fatalError (and may also leave
  // a partial Document with no documentElement). Normalise both paths to a
  // single IDSParseError so callers see consistent failures.
  let doc: Document;
  try {
    doc = parser.parseFromString(xmlString, 'text/xml');
  } catch (err) {
    throw new IDSParseError(
      'Failed to parse IDS XML',
      err instanceof Error ? err.message : String(err),
    );
  }

  const parseError =
    typeof (doc as { querySelector?: (s: string) => Element | null }).querySelector === 'function'
      ? (doc as { querySelector: (s: string) => Element | null }).querySelector('parsererror')
      : null;
  if (parseError) {
    throw new IDSParseError(
      'Invalid XML format',
      parseError.textContent || undefined
    );
  }

  const root = doc.documentElement;
  // xmldom can return a Document with no root on certain error modes —
  // surface that as a parse error rather than a confusing TypeError on
  // root.localName below.
  if (!root) {
    throw new IDSParseError(
      'Failed to parse IDS XML',
      'Parser returned a document with no root element.',
    );
  }

  // Validate root element
  if (root.localName !== 'ids') {
    throw new IDSParseError(
      `Invalid root element: expected "ids", got "${root.localName}"`
    );
  }

  const document: IDSDocument = {
    info: parseInfo(root),
    specifications: parseSpecifications(root),
    schemaLocation:
      root.getAttribute('xsi:schemaLocation') ||
      root.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'schemaLocation') ||
      undefined,
  };
  if (options?.preview?.ids11 === true) applyIds11Preview(root, document, parseFacet);
  return document;
}

/** Parse the <specifications> section */
function parseSpecifications(root: Element): IDSSpecification[] {
  const specsContainer = getChildElement(root, 'specifications');
  if (!specsContainer) {
    return [];
  }

  const specElements = getChildElements(specsContainer, 'specification');
  return specElements.map((el, index) => parseSpecification(el, index));
}

/**
 * Parse a single <specification>
 */
function parseSpecification(el: Element, index: number): IDSSpecification {
  const nameAttr = el.getAttribute('name');
  const name = nameAttr || `Specification ${index + 1}`;
  const ifcVersionAttr = el.getAttribute('ifcVersion') || 'IFC4';

  // Parse IFC versions (can be space-separated)
  const ifcVersions = ifcVersionAttr
    .split(/\s+/)
    .map((v) => normalizeIfcVersion(v))
    .filter((v): v is IFCVersion => v !== null);

  // Parse applicability
  const applicabilityEl = getChildElement(el, 'applicability');
  const applicability: IDSApplicability = {
    facets: applicabilityEl ? parseFacets(applicabilityEl) : [],
    cardinality: applicabilityEl?.getAttribute('cardinality') ?? undefined,
  };

  // Parse minOccurs/maxOccurs with NaN validation
  // Per IDS 1.0 spec, these are on the <applicability> element,
  // but also check the <specification> element for backwards compatibility
  // Use nullish coalescing (??) instead of || because "0" is falsy in JS
  // but is a valid attribute value for minOccurs/maxOccurs
  const minOccursAttr =
    (applicabilityEl ? applicabilityEl.getAttribute('minOccurs') : null) ??
    el.getAttribute('minOccurs');
  const maxOccursAttr =
    (applicabilityEl ? applicabilityEl.getAttribute('maxOccurs') : null) ??
    el.getAttribute('maxOccurs');

  let minOccurs: number | undefined;
  if (minOccursAttr !== null) {
    const parsed = parseInt(minOccursAttr, 10);
    if (Number.isFinite(parsed)) {
      minOccurs = parsed;
    }
  }

  let maxOccurs: number | 'unbounded' | undefined;
  if (maxOccursAttr !== null) {
    const parsed = parseInt(maxOccursAttr, 10);
    if (maxOccursAttr === 'unbounded') {
      maxOccurs = 'unbounded';
    } else if (Number.isFinite(parsed)) {
      maxOccurs = parsed;
    }
  }

  // Apply IDS 1.0 default: an `<applicability>` without an explicit
  // `minOccurs` is REQUIRED — at least one applicable entity must
  // match. Authors opt out by setting `minOccurs="0"` (optional) or
  // using a `prohibited` requirement. We canonicalise here so every
  // downstream consumer (validator, audit, UI) sees the same shape
  // and doesn't need to remember the default lives elsewhere. Only
  // applies when an `<applicability>` element actually exists; specs
  // without applicability metadata leave the field undefined.
  if (minOccurs === undefined && (applicabilityEl || maxOccurs !== undefined)) {
    minOccurs = 1;
  }

  // Parse requirements
  const requirementsEl = getChildElement(el, 'requirements');
  const requirements: IDSRequirement[] = requirementsEl
    ? parseRequirements(requirementsEl)
    : [];

  const spec: IDSSpecification = {
    id: el.getAttribute('identifier') || `spec-${index}`,
    name,
    description: el.getAttribute('description') || undefined,
    instructions: el.getAttribute('instructions') || undefined,
    identifier: el.getAttribute('identifier') || undefined,
    ifcVersions: ifcVersions.length > 0 ? ifcVersions : ['IFC4'],
    ifcVersionRaw: el.getAttribute('ifcVersion') || undefined,
    applicability,
    requirements,
    minOccurs,
    maxOccurs,
  };
  // An authored "Specification <n>" is a name, not the fill-in (#10542).
  if (nameAttr) markNameAuthored(spec);
  return spec;
}

/**
 * Normalize an IFC version string by the parser's FILE_SCHEMA family rule, so
 * `IFC4X3_ADD2` and an IFC 4.4 draft (`IFC4X4_DEV_*`) are IFC4X3 here as they
 * are for a model. IDS has no IFC5 version.
 */
function normalizeIfcVersion(version: string): IFCVersion | null {
  // No `toUpperCase()`: `schemaFromIdentifier` folds ASCII only, as the model parser does.
  const family = schemaFromIdentifier(version.replace(/[^A-Za-z0-9]/g, ''));
  return family === undefined || family === 'IFC5' ? null : family;
}

/**
 * Parse requirements section
 */
function parseRequirements(parent: Element): IDSRequirement[] {
  const requirements: IDSRequirement[] = [];
  let reqIndex = 0;

  for (const child of Array.from(parent.children)) {
    const parsed = parseFacet(child);
    // IDS 1.0 allows @uri on property, classification and material facets in
    // requirements only (in applicability it is IDS 1.1, read by the preview pass).
    const facet = parsed && (parsed.type === 'property' || parsed.type === 'classification' || parsed.type === 'material') ? { ...parsed, ...uriOf(child) } : parsed;
    if (facet) {
      // IDS 1.0 uses `cardinality="required|optional|prohibited"` on the
      // requirement facet. 0.9.7 used minOccurs/maxOccurs. Honour both;
      // the cardinality attribute wins when present.
      const cardinalityAttr = child.getAttribute('cardinality');
      const minOccurs = child.getAttribute('minOccurs');
      const maxOccurs = child.getAttribute('maxOccurs');

      let optionality: RequirementOptionality = 'required';
      // The XSD enum values are case-sensitive lowercase; preserve any
      // non-canonical raw input so the auditor can flag it instead of
      // letting the parser silently default to `required`.
      let cardinalityRaw: string | undefined;
      if (cardinalityAttr !== null) {
        if (
          cardinalityAttr === 'required' ||
          cardinalityAttr === 'optional' ||
          cardinalityAttr === 'prohibited'
        ) {
          optionality = cardinalityAttr as RequirementOptionality;
        } else {
          // Tolerate case differences for the runtime mapping (so
          // `"Required"` still parses) but record the raw value so the
          // audit can flag it.
          const lower = cardinalityAttr.toLowerCase();
          if (
            lower === 'required' ||
            lower === 'optional' ||
            lower === 'prohibited'
          ) {
            optionality = lower as RequirementOptionality;
          }
          cardinalityRaw = cardinalityAttr;
        }
      } else if (minOccurs === '0' && maxOccurs === '0') {
        optionality = 'prohibited';
      } else if (minOccurs === '0') {
        optionality = 'optional';
      }

      requirements.push({
        id: `req-${reqIndex++}`,
        facet,
        optionality,
        cardinalityRaw,
        description: child.getAttribute('description') || undefined,
        instructions: child.getAttribute('instructions') || undefined,
      });
    }
  }

  return requirements;
}

