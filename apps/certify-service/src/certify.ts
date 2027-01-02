/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Runs the verified programs on one file and turns their report into the body of a receipt. */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSchema, type SchemaRelease } from '@ifc-lite/validate';
import { validateWithRattle, type RattleFinding, type RattleValidationReport } from '@ifc-lite/validate/rattle';
import { RECEIPT_FORMAT, type ReceiptBody, type ReceiptFinding, type ReceiptVerdict } from '@ifc-lite/certify-receipt';
import type { Release } from './config.js';
import { headerViewDefinition } from './header.js';

export interface CertifyOptions {
  binDir: string;
  release: Release;
  issuer: string;
  timeoutMs: number;
  maxFindings: number;
}

const MESSAGE_LIMIT = 400;

/** Text cut inside a surrogate pair has no canonical JSON form and could not be signed. */
const clean = (text: string): string => (text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT - 1)}…` : text).toWellFormed();

/** The adapter asks its caller for the EXPRESS schema of IFC2X3. Who sends a file to this service cannot give one. */
const NEEDS_SCHEMA_FILE = /^IFC2X3 needs IFC2X3_TC1\.exp; pass it as the EXPRESS schema$/;

export function receiptFinding(finding: RattleFinding): ReceiptFinding {
  const { category, rule, check, message, instance, entity, attribute, span } = finding;
  return {
    category, rule, check, message: clean(message),
    ...(instance !== undefined ? { instance } : {}), ...(entity !== undefined ? { entity } : {}), ...(attribute !== undefined ? { attribute } : {}),
    ...(span !== undefined ? { byteStart: span.start, byteEnd: span.end } : {}),
  };
}

/** A pass needs more than an empty list of findings: every check and every rule must have given its answer. */
export function verdictOf({ schema, valid, findings, notEvaluated, attestation }: RattleValidationReport): ReceiptVerdict {
  // Without that finding, the file is open for another reason.
  if (schema === 'unsupported' && findings.length > 0) return 'unsupported';
  if (findings.length > 0) return 'fail';
  // UNKNOWN can also mean a comparison the engine cannot decide. A receipt must
  // not turn that ambiguity into a successful check or a schema violation.
  if (attestation.whereUnknown > 0) return 'incomplete';
  const complete = Object.values(attestation.checks).every(status => status === 'complete');
  return valid && complete && notEvaluated.length === 0 ? 'pass' : 'incomplete';
}

interface RuleCoverage {
  total: number;
  skipped: string[];
}
const coverageByFile = new Map<string, Promise<RuleCoverage>>();

async function readRuleCoverage(binDir: string, family: SchemaRelease): Promise<RuleCoverage> {
  if (family === 'IFC2X3') {
    const { entities } = await loadSchema(family);
    return { total: new Set([...entities.values()].flatMap(entity => entity.rules.map(({ declaredBy, rule }) => `${declaredBy}.${rule.label}`))).size, skipped: [] };
  }
  const list = JSON.parse(await readFile(join(binDir, `${family.toLowerCase()}.where.json`), 'utf8')) as { total: number; rules: Array<{ name: string }> };
  const compiled = new Set(list.rules.map(rule => rule.name.toUpperCase()));
  const names = new Set<string>();
  for (const entity of (await loadSchema(family)).entities.values()) {
    for (const { declaredBy, rule } of entity.rules) names.add(`${declaredBy}.${rule.label}`);
  }
  const skipped = [...names].filter(name => !compiled.has(name.toUpperCase())).sort();
  if (skipped.length !== list.total - list.rules.length) throw new Error(`The rule list of ${family} does not add up: ${skipped.length} skipped of ${list.total}`);
  return { total: list.total, skipped };
}

function ruleCoverage(binDir: string, family: SchemaRelease): Promise<RuleCoverage> {
  const key = `${binDir}|${family}`;
  let coverage = coverageByFile.get(key);
  if (!coverage) {
    coverage = readRuleCoverage(binDir, family);
    coverage.catch(() => coverageByFile.delete(key));
    coverageByFile.set(key, coverage);
  }
  return coverage;
}

export interface CertifyResult {
  body: ReceiptBody;
  /** Every finding, also those beyond the limit of the receipt. */
  findings: ReceiptFinding[];
}

export async function certify(source: Uint8Array, options: CertifyOptions): Promise<CertifyResult> {
  const { binDir, release, issuer, timeoutMs, maxFindings } = options;
  // The manifest is read once, so the bytes that were compared with the pin are the ones that check the programs.
  const manifest = await readFile(join(binDir, 'SHA256SUMS'));
  // The checks of the unproved TypeScript validator would change verdicts, so they start with a rollout of their own.
  const report = await validateWithRattle(source, { binDir, verifySums: manifest, timeoutMs, ordinaryChecks: false });
  const { attestation, schema } = report;
  if (attestation.manifestSha256 !== release.manifestSha256) throw new Error(`SHA256SUMS is not the one of release ${release.commit}`);

  const { checks, counts, placements, schemaFamily } = attestation;
  const rules = schemaFamily ? await ruleCoverage(binDir, schemaFamily) : { total: 0, skipped: [] };
  const findings = report.findings.map(receiptFinding);
  const notEvaluated = report.notEvaluated.map(({ label, reason }) => clean(`${label}: ${NEEDS_SCHEMA_FILE.test(reason) ? 'This service does not check this for IFC2X3 yet.' : reason}`));
  // No schema and no finding: the guard left this file open before anything of it was read. An unsupported schema is a finding.
  const [unread] = schema === 'unsupported' && findings.length === 0 ? report.schemaIdentifiers ?? [] : [];
  const hashes = (items: ReadonlyArray<{ name: string; sha256: string }>) => Object.fromEntries(items.map(({ name, sha256 }) => [name, sha256]));
  const body: ReceiptBody = {
    format: RECEIPT_FORMAT, issuer, issuedAt: new Date().toISOString(),
    model: {
      sha256: attestation.sourceSha256, bytes: attestation.sourceBytes, schema: schema === 'unsupported' ? null : schema,
      declaredSchema: (report.schemaIdentifiers ?? []).map(clean), headerViewDefinition: unread ?? headerViewDefinition(source),
    },
    verdict: verdictOf(report),
    coverage: {
      whereCompiled: attestation.whereRulesCompiled, whereTotal: rules.total, skippedRules: rules.skipped,
      // Not judged, and without effect on the verdict.
      outOfScope: [...attestation.notCovered, ...(report.headerNote === undefined ? [] : [clean(report.headerNote)])],
      checks: { ...checks }, notEvaluated, records: counts.records, fields: counts.fields,
      whereApplications: attestation.whereApplications, whereUnknown: attestation.whereUnknown,
      placements: { total: placements.total, rational: placements.rational, irrational: placements.irrational, errors: placements.errors },
    },
    verifier: {
      engine: 'rattle', rattleIfcCommit: release.commit, manifestSha256: release.manifestSha256,
      binarySha256s: hashes(attestation.binariesUsed), bundleSha256s: hashes(attestation.bundlesUsed), axioms: 0, total: true,
    },
    findingsTotal: findings.length,
    findings: findings.slice(0, maxFindings),
  };
  return { body, findings };
}
