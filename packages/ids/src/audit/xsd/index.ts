/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * XSD-level checks for an IDS document.
 *
 * Rather than ship a full XSD interpreter (or pull `libxml2-wasm` into a
 * TypeScript package), we hard-code the rules from `ids.xsd` 1.0 — the
 * schema is small, finite and slow-moving. Each check below corresponds to
 * a constraint that's expressible in the XSD; the references in comments
 * point at the relevant element/attribute definition.
 */

import type {
  FacetType,
  IDSConstraint,
  IDSDocument,
  IDSFacet,
  IDSSpecification,
  IFCVersion,
} from '../../types.js';
import { formatAuditMessage } from '../messages.js';
import type { IDSAuditIssue } from '../types.js';
import { isValidLexicalForXsType } from '../../constraints/xsd-lexical.js';
import { isNameAuthored, isTitleAuthored } from '../../parser/authored-values.js';

// info/author's element declaration is an inline restriction of xs:string,
// not the named ids:upperCaseName/ids:relations types — so it has no home in
// the shared XS_VALUE_REGEX table and is checked directly here.
const INFO_AUTHOR_PATTERN = /^[^@]+@[^.]+\..+$/;

const ALLOWED_IFC_VERSIONS: ReadonlyArray<IFCVersion> = [
  'IFC2X3',
  'IFC4',
  'IFC4X3_ADD2',
  'IFC4X3',
];

const RECOGNISED_IFC_VERSION_TOKENS = new Set([
  'IFC2X3',
  'IFC4',
  'IFC4X3',
  'IFC4X3_ADD2',
]);

// Human-readable allowed-set text for enum-violation messages, derived from
// the canonical token list so the message never drifts from what is accepted.
const ALLOWED_IFC_VERSIONS_TEXT = [...RECOGNISED_IFC_VERSION_TOKENS].join(', ');

function isRecognisedIfcVersionToken(t: string): boolean {
  return RECOGNISED_IFC_VERSION_TOKENS.has(
    t.toUpperCase().replace(/[^A-Z0-9_]/g, '')
  );
}

// Facets that may appear inside an `<applicability>` block.
const APPLICABILITY_FACETS = new Set<FacetType>([
  'entity',
  'attribute',
  'classification',
  'material',
  'partOf',
  'property',
]);

/**
 * Recognised IDS XSD schema URLs. Upstream IDS-Audit-tool keeps the
 * authoritative list in `SchemaProviders/`; we mirror it here. The
 * audit raises Report 107 when `xsi:schemaLocation` points elsewhere.
 */
const RECOGNISED_IDS_SCHEMA_URLS: ReadonlyArray<string> = [
  'http://standards.buildingsmart.org/IDS/1.0/ids.xsd',
  'http://standards.buildingsmart.org/IDS/0.9.7/ids.xsd',
  'http://standards.buildingsmart.org/IDS/0.9.6/ids.xsd',
  'http://standards.buildingsmart.org/IDS/ids.xsd',
];

export function runXsdAudit(doc: IDSDocument): IDSAuditIssue[] {
  const issues: IDSAuditIssue[] = [];
  if (doc.schemaLocation) {
    // schemaLocation is a whitespace-separated list of `namespace url`
    // pairs; pull the URL paired with the IDS namespace.
    const tokens = doc.schemaLocation.split(/\s+/).filter((t) => t.length > 0);
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const ns = tokens[i];
      const url = tokens[i + 1];
      if (ns === 'http://standards.buildingsmart.org/IDS') {
        if (!RECOGNISED_IDS_SCHEMA_URLS.includes(url)) {
          const detail = { key: 'schemaLocationUnrecognised', url };
          issues.push({
            severity: 'error',
            code: 'E_XSD_SCHEMA_LOCATION',
            message: formatAuditMessage('schemaLocationUnrecognised', detail),
            path: 'schemaLocation',
            detail,
          });
        }
      }
    }
  }
  if (
    !doc.info.title ||
    doc.info.title.trim() === '' ||
    (doc.info.title === 'Untitled IDS' && !isTitleAuthored(doc.info))
  ) {
    // The XSD requires <title>. Treat a missing or
    // empty title as a warning rather than error — most authoring tools
    // accept it, and consumers care more about specification content
    // than the document-level title. "Untitled IDS" is the parser's
    // fill-in for a missing title, unless the parser read it from the
    // XML (#10542).
    issues.push({
      severity: 'warning',
      code: 'W_XSD_MISSING_TITLE',
      message: formatAuditMessage('missingDocumentTitle'),
      path: 'info.title',
      detail: { key: 'missingDocumentTitle' },
    });
  }
  if (doc.info.author && !INFO_AUTHOR_PATTERN.test(doc.info.author)) {
    // info/author's inline restriction: pattern value="[^@]+@[^\.]+\..+".
    const detail = { key: 'invalidAuthorEmail', value: doc.info.author };
    issues.push({
      severity: 'error',
      code: 'E_XSD_PATTERN',
      message: formatAuditMessage('invalidAuthorEmail', detail),
      path: 'info.author',
      detail,
    });
  }
  if (doc.info.date && !isValidLexicalForXsType(doc.info.date, 'xs:date')) {
    // info/date is typed xs:date (CCYY-MM-DD, optional timezone).
    const detail = { key: 'invalidInfoDate', value: doc.info.date };
    issues.push({
      severity: 'error',
      code: 'E_XSD_PATTERN',
      message: formatAuditMessage('invalidInfoDate', detail),
      path: 'info.date',
      detail,
    });
  }
  if (doc.specifications.length === 0) {
    // ids:specificationsType requires at least one <specification>
    // (minOccurs="1").
    issues.push({
      severity: 'error',
      code: 'E_XSD_STRUCTURE',
      message: formatAuditMessage('noSpecifications'),
      path: 'specifications',
      detail: { key: 'noSpecifications' },
    });
  }
  doc.specifications.forEach((spec, i) => auditSpecification(spec, i, issues));
  return issues;
}

function auditSpecification(
  spec: IDSSpecification,
  i: number,
  issues: IDSAuditIssue[]
): void {
  const path = `specifications[${i}]`;
  // "Specification <n>" is the parser's fill-in for a missing @name, unless
  // the parser read it from the XML (#10542).
  if (
    !spec.name ||
    spec.name.trim() === '' ||
    (/^Specification \d+$/.test(spec.name) && !isNameAuthored(spec))
  ) {
    issues.push({
      severity: 'error',
      code: 'E_XSD_REQUIRED_ATTR',
      message: formatAuditMessage('missingSpecName'),
      path: `${path}.name`,
      detail: { key: 'missingSpecName' },
    });
  }
  if (!spec.ifcVersions || spec.ifcVersions.length === 0) {
    issues.push({
      severity: 'error',
      code: 'E_XSD_REQUIRED_ATTR',
      message: formatAuditMessage('missingSpecIfcVersion'),
      path: `${path}.ifcVersion`,
      detail: { key: 'missingSpecIfcVersion' },
    });
  } else {
    for (const v of spec.ifcVersions) {
      if (!ALLOWED_IFC_VERSIONS.includes(v)) {
        const detail = {
          key: 'invalidIfcVersion',
          value: v,
          allowed: ALLOWED_IFC_VERSIONS_TEXT,
        };
        issues.push({
          severity: 'error',
          code: 'E_XSD_ENUM',
          message: formatAuditMessage('invalidIfcVersion', detail),
          path: `${path}.ifcVersion`,
          detail,
        });
      }
    }
  }
  // The parser silently drops tokens it can't normalise. Re-inspect the
  // raw attribute string so authoring mistakes like
  // `ifcVersion="IFC2X3 INVALIDIFCVERSION"` get flagged.
  if (spec.ifcVersionRaw) {
    const tokens = spec.ifcVersionRaw.split(/\s+/).filter((t) => t.length > 0);
    for (const t of tokens) {
      if (!isRecognisedIfcVersionToken(t)) {
        const detail = {
          key: 'invalidIfcVersionToken',
          value: t,
          allowed: ALLOWED_IFC_VERSIONS_TEXT,
        };
        issues.push({
          severity: 'error',
          code: 'E_XSD_ENUM',
          message: formatAuditMessage('invalidIfcVersionToken', detail),
          path: `${path}.ifcVersion`,
          detail,
        });
      }
    }
  }
  if (spec.applicability.facets.length === 0) {
    issues.push({
      severity: 'error',
      code: 'E_XSD_STRUCTURE',
      message: formatAuditMessage('emptyApplicability'),
      path: `${path}.applicability`,
      detail: { key: 'emptyApplicability' },
    });
  }
  spec.applicability.facets.forEach((facet, fi) => {
    auditFacet(facet, `${path}.applicability.facets[${fi}]`, issues);
  });
  if (spec.requirements.length === 0 && typeof spec.maxOccurs !== 'number') {
    // The XSD allows zero requirements but conventional authoring tools
    // surface this as a warning — a spec with no requirements does nothing.
    //
    // Exception: when the applicability declares an explicit numeric
    // `maxOccurs`, the cardinality itself IS the assertion, so empty
    // requirements are intentional and correct — not a no-op. The common
    // case is a *prohibited* spec (`maxOccurs="0"`): it passes only when
    // no entity matches the applicability, and the IDS spec forbids
    // attaching requirements to it at all (a bounded `maxOccurs="N"` is a
    // count assertion in the same vein). Flagging those is a false
    // positive. (#1444)
    issues.push({
      severity: 'warning',
      code: 'W_XSD_NO_REQUIREMENTS',
      message: formatAuditMessage('noRequirements'),
      path: `${path}.requirements`,
      detail: { key: 'noRequirements' },
    });
  }
  spec.requirements.forEach((req, ri) => {
    auditFacet(req.facet, `${path}.requirements[${ri}]`, issues);
  });
}

function auditFacet(
  facet: IDSFacet,
  path: string,
  issues: IDSAuditIssue[]
): void {
  if (!APPLICABILITY_FACETS.has(facet.type)) {
    const detail = { key: 'unknownFacetType', facetType: String(facet.type ?? '') };
    issues.push({
      severity: 'error',
      code: 'E_XSD_STRUCTURE',
      message: formatAuditMessage('unknownFacetType', detail),
      path,
      facetType: facet.type,
      detail,
    });
    return;
  }

  switch (facet.type) {
    case 'entity':
      checkConstraintRequired(facet.name, `${path}.name`, 'entity.name', issues, facet.type);
      break;
    case 'attribute':
      checkConstraintRequired(facet.name, `${path}.name`, 'attribute.name', issues, facet.type);
      break;
    case 'property':
      checkConstraintRequired(
        facet.propertySet,
        `${path}.propertySet`,
        'property.propertySet',
        issues,
        facet.type
      );
      checkConstraintRequired(
        facet.baseName,
        `${path}.baseName`,
        'property.baseName',
        issues,
        facet.type
      );
      break;
    case 'partOf':
      // Relation/entity validity is per-version and lives in the IFC
      // schema audit pass — leave it alone here.
      break;
    case 'classification':
      // `ids:classificationType` sequence is `value (0..1), system (1..1)` —
      // `<system>` is the only required child.
      checkConstraintRequired(
        facet.system,
        `${path}.system`,
        'classification.system',
        issues,
        facet.type
      );
      break;
    case 'material':
      // Allows all-optional fields per the XSD; no required attributes to
      // check here.
      break;
  }

  if (facet.type === 'property' && facet.dataType?.type === 'simpleValue') {
    // `property/@dataType` is `ids:upperCaseName`, a restriction of
    // `xs:normalizedString` with `<xs:pattern value="[A-Z]+"/>` — letters
    // only, all upper-case. `findDataType` in the IFC-schema pass matches
    // case-insensitively on purpose (it identifies *which* IFC type was
    // meant, typo-tolerantly); this check is the separate XSD-conformance
    // question of whether the literal attribute value is even well-formed.
    const dt = facet.dataType.value ?? '';
    if (dt !== '' && !/^[A-Z]+$/.test(dt)) {
      const detail = { key: 'dataTypeCase', value: dt };
      issues.push({
        severity: 'error',
        code: 'E_XSD_PATTERN',
        message: formatAuditMessage('dataTypeCase', detail),
        path: `${path}.dataType`,
        facetType: facet.type,
        detail,
      });
    }
  }
}

function checkConstraintRequired(
  c: IDSConstraint | undefined,
  path: string,
  field: string,
  issues: IDSAuditIssue[],
  facetType: FacetType
): void {
  if (!c) {
    const detail = { key: 'fieldRequired', field };
    issues.push({
      severity: 'error',
      code: 'E_XSD_REQUIRED_ATTR',
      message: formatAuditMessage('fieldRequired', detail),
      path,
      facetType,
      detail,
    });
    return;
  }
  if (c.type === 'simpleValue' && (!c.value || c.value.trim() === '')) {
    const detail = { key: 'fieldNonEmpty', field };
    issues.push({
      severity: 'error',
      code: 'E_XSD_REQUIRED_ATTR',
      message: formatAuditMessage('fieldNonEmpty', detail),
      path,
      facetType,
      detail,
    });
  }
}
