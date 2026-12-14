/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Run document version 2: version 1 plus `review.disposition` (an accepted
 * clash that was ignored). Additive: every version 1 type, function and
 * schema is unchanged, and a document is written as version 2 only when a
 * review carries a disposition (`buildAnyClashRunDocument`); otherwise it is
 * the same version 1 document `buildClashRunDocument` writes. Readers that
 * take both use `AnyClashRunDocument` and `validateAnyClashRunDocument`.
 */

import type { ClashReview } from './types.js';
import {
  buildClashRunDocument, CLASH_RUN_DOCUMENT_SCHEMA_ID, CLASH_RUN_DOCUMENT_VERSION,
  type BuildClashRunDocumentInput, type ClashRunDocument, type ClashRunFinding,
} from './run-document.js';
import { CLASH_RUN_DOCUMENT_JSON_SCHEMA, validateClashRunDocument } from './run-document-schema.js';

/** The layout version that adds `review.disposition`. */
export const CLASH_RUN_DOCUMENT_DISPOSITION_VERSION = 2;
/** `$id` of the version 2 schema; also a version 2 document's `schema` field. */
export const CLASH_RUN_DOCUMENT_V2_SCHEMA_ID = 'https://ifclite.dev/schemas/clash-run/v2.json';

/** A version 2 finding: its review may carry a disposition. */
export interface ClashRunFindingV2 extends Omit<ClashRunFinding, 'review'> {
  review?: ClashReview;
}

export interface ClashRunDocumentV2 extends Omit<ClashRunDocument, 'schema' | 'version' | 'findings'> {
  schema: typeof CLASH_RUN_DOCUMENT_V2_SCHEMA_ID;
  version: typeof CLASH_RUN_DOCUMENT_DISPOSITION_VERSION;
  findings: ClashRunFindingV2[];
}

/** Either layout version, for readers. */
export type AnyClashRunDocument = ClashRunDocument | ClashRunDocumentV2;

/**
 * Build a run document that keeps review dispositions: version 1, exactly as
 * `buildClashRunDocument` writes it, unless a review carries a disposition;
 * then version 2 with the dispositions on those reviews.
 */
export function buildAnyClashRunDocument(input: BuildClashRunDocumentInput): AnyClashRunDocument {
  const v1 = buildClashRunDocument(input);
  const reviews = input.reviews ?? {};
  const legacy = input.legacyReviews ?? {};
  // The same lookup as the writer: by slot-qualified key, else by legacy key.
  const reviewOf = (finding: ClashRunFinding): ClashReview | undefined =>
    (finding.key !== null && Object.hasOwn(reviews, finding.key) ? reviews[finding.key] : undefined)
    ?? (Object.hasOwn(legacy, finding.legacyKey) ? legacy[finding.legacyKey] : undefined);
  const dispositionOf = (finding: ClashRunFinding) => reviewOf(finding)?.disposition;
  if (!v1.findings.some((finding) => dispositionOf(finding) !== undefined)) return v1;
  return {
    ...v1,
    schema: CLASH_RUN_DOCUMENT_V2_SCHEMA_ID,
    version: CLASH_RUN_DOCUMENT_DISPOSITION_VERSION,
    findings: v1.findings.map((finding): ClashRunFindingV2 => {
      const disposition = dispositionOf(finding);
      return disposition !== undefined && finding.review ? { ...finding, review: { ...finding.review, disposition } } : finding;
    }),
  };
}

export type AnyClashRunValidation = { ok: true; document: AnyClashRunDocument } | { ok: false; errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Check a document of either version. Version 1 goes through
 * `validateClashRunDocument` unchanged. Version 2 is checked as the version 1
 * document it extends, with each disposition checked on its own: `'ignored'`,
 * and only on an accepted review.
 */
export function validateAnyClashRunDocument(value: unknown): AnyClashRunValidation {
  const raw: unknown = value;
  if (!isRecord(value) || value.version !== CLASH_RUN_DOCUMENT_DISPOSITION_VERSION) return validateClashRunDocument(value);
  const errors: string[] = [];
  if (value.schema !== CLASH_RUN_DOCUMENT_V2_SCHEMA_ID) errors.push(`$.schema: expected ${JSON.stringify(CLASH_RUN_DOCUMENT_V2_SCHEMA_ID)}`);
  const findings = Array.isArray(value.findings) ? value.findings : [];
  // The version 1 view of it: same document without the dispositions, which version 1 does not have.
  const asV1Findings = findings.map((finding: unknown, i: number) => {
    if (!isRecord(finding) || !isRecord(finding.review) || !Object.hasOwn(finding.review, 'disposition')) return finding;
    const { disposition, ...review } = finding.review;
    if (disposition !== 'ignored') errors.push(`$.findings[${i}].review.disposition: expected "ignored"`);
    else if (review.status !== 'accepted') errors.push(`$.findings[${i}].review.disposition: only an accepted review has one`);
    return { ...finding, review };
  });
  const v1 = validateClashRunDocument({ ...value, schema: CLASH_RUN_DOCUMENT_SCHEMA_ID, version: CLASH_RUN_DOCUMENT_VERSION, findings: Array.isArray(value.findings) ? asV1Findings : value.findings });
  if (!v1.ok) errors.push(...v1.errors);
  return errors.length ? { ok: false, errors } : { ok: true, document: raw as ClashRunDocumentV2 };
}

type Schema = Record<string, unknown>;
type MutableV2Schema = Schema & { properties: Record<string, Schema> };
const cloneSchema = (value: unknown): MutableV2Schema => JSON.parse(JSON.stringify(value)) as MutableV2Schema;

let v2Schema: Schema | null = null;

/**
 * The version 2 JSON Schema: the version 1 schema, with `review.disposition`
 * (accepted reviews only). Built on first use and kept: nothing runs at module
 * load, so the package stays side-effect free.
 */
export function getClashRunDocumentV2JsonSchema(): Schema {
  if (v2Schema) return v2Schema;
  const schema = cloneSchema(CLASH_RUN_DOCUMENT_JSON_SCHEMA);
  schema.$id = CLASH_RUN_DOCUMENT_V2_SCHEMA_ID;
  schema.title = 'ifc-lite clash run (version 2)';
  schema.description = 'Version 1 plus review.disposition: an accepted review may record that the clash was ignored. Written only when a review carries one.';
  schema.properties.schema = { const: CLASH_RUN_DOCUMENT_V2_SCHEMA_ID };
  schema.properties.version = { const: CLASH_RUN_DOCUMENT_DISPOSITION_VERSION };
  const finding = (schema.properties.findings as { items: { properties: { review: Schema & { properties: Record<string, unknown> } } } }).items;
  const review = finding.properties.review;
  review.properties.disposition = { enum: ['ignored'] };
  // `disposition` is declared beside its `required`, so the schema compiles under ajv's strict mode (`strictRequired`).
  review.anyOf = [{ not: { properties: { disposition: true }, required: ['disposition'] } }, { properties: { status: { const: 'accepted' } } }];
  v2Schema = schema;
  return schema;
}
