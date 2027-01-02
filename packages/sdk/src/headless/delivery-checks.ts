/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model loading and per-check evaluation for `ifc-lite delivery`.
 *
 * Three outcomes exist for every check, never just two:
 *  - `pass`   — the check ran and found nothing to report.
 *  - `fail`   — the check ran and found a violation.
 *  - `error`  — the check could NOT be run (unreadable model, unreadable or
 *               unparsable IDS/rules file, an IDS document declaring zero
 *               specifications, or a `.rules.json` rule or IDS specification
 *               the `@ifc-lite/rules` or `@ifc-lite/ids` engine itself could
 *               not evaluate, `SpecificationResult.error` set). An unevaluable check must
 *               never be folded into `pass`: a delivery report that
 *               silently skips a rule and still reads as clean is worse
 *               than no report.
 *
 * `loadModelForDelivery` deliberately does NOT reuse `loader.ts`'s
 * `loadIfcFile`/`loadIfcBytes`: those call `process.exit(1)` directly on an
 * empty, non-STEP, or unparsable file, which is correct for a single-file
 * command but would kill the whole `delivery` process on the SECOND model in
 * a multi-model recipe just because the first one was bad. This loader
 * performs the same validation (STEP signature, ifcZIP unwrap, parse) but
 * returns a `{ error }` result instead of exiting, so one unreadable model
 * becomes one `error` entry in the report — never a crashed run and never a
 * silently-passing verdict.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { ambiguityOf, OPEN_FILE_REASONS } from '@ifc-lite/encoding';
import { IfcParser, assertParsedEntities, unwrapIfcZipView, type IfcDataStore } from '@ifc-lite/parser';
import { readTextFile, type ReadText } from './delivery-recipe.js';
import { computeValidationIssues } from './compute-validation-issues.js';
import { FILE_NOT_EVALUATED, type ValidationIssue } from './validation-issues.js';

export type CheckStatus = 'pass' | 'fail' | 'error';

export interface LoadedModel {
  path: string;
  /** SHA-256 of the exact bytes read from disk (post ifcZIP unwrap: the STEP text actually checked). */
  sha256: string;
  /**
   * The SAME identity the viewer stores as `FederatedModel.sourceFingerprint`
   * (#5138 PR 7b review) — `sourceModelIdentity(basename, bytes)`,
   * `@ifc-lite/cache`'s spread-sampled xxhash64 over the post-unwrap bytes,
   * prefixed with the file's base name exactly as `useIfcLoader.ts` builds
   * `modelSourceIdentity` (for an `oci://` model, the layer's title name). A `.rules.json` rule set's `targets.modelFingerprints`
   * (saved from `RuleModelPicker`, which persists `model.sourceFingerprint`
   * verbatim) only resolves against a headless model when this matches
   * bit-for-bit — a SHA-256 (a different algorithm entirely) never would.
   */
  sourceFingerprint: string;
  store: IfcDataStore;
}

export interface ModelLoadError {
  path: string;
  error: string;
}

const STEP_TAG = 'ISO-10303-21';

function matchesStepTag(bytes: Uint8Array, at: number): boolean {
  if (at + STEP_TAG.length > bytes.length) return false;
  for (let k = 0; k < STEP_TAG.length; k++) {
    const b = bytes[at + k];
    if ((b >= 0x61 && b <= 0x7a ? b - 32 : b) !== STEP_TAG.charCodeAt(k)) return false;
  }
  return true;
}

function skipStepLeadTrivia(bytes: Uint8Array, i: number, allowEmptySlashes: (at: number) => boolean): number {
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x20 || (b >= 0x09 && b <= 0x0d)) { i++; continue; }
    if (b !== 0x2f || bytes[i + 1] !== 0x2a) break;
    if (bytes[i + 2] === 0x2f && allowEmptySlashes(i + 3)) return i + 3;
    let closed = false;
    for (i += 2; i < bytes.length; i++) {
      if (bytes[i] !== 0x2a) continue;
      let j = i + 1;
      while (j < bytes.length && (bytes[j] < 0x20 || bytes[j] > 0x7e)) j++;
      if (bytes[j] === 0x2f) { i = j + 1; closed = true; break; }
    }
    if (!closed) return -1;
  }
  return i;
}

/** Anchored STEP-start check matching `validateStepInput`'s `STEP_START` plus optional BOM/comments. */
function startsLikeStep(bytes: Uint8Array): boolean {
  const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const tagAt = skipStepLeadTrivia(bytes, start, at => matchesStepTag(bytes, at));
  if (tagAt < 0 || !matchesStepTag(bytes, tagAt)) return false;
  const semiAt = skipStepLeadTrivia(bytes, tagAt + STEP_TAG.length, at => bytes[at] === 0x3b);
  return semiAt >= 0 && bytes[semiAt] === 0x3b;
}

/** Load one model file for delivery checking, never throwing and never exiting the process. */
export async function loadModelForDelivery(
  path: string,
  openModelInput: (path: string) => Promise<{ bytes: Uint8Array; name: string }> = async (file) => ({
    bytes: await readFile(file), name: basename(file),
  }),
  options?: { allowPartialRead?: boolean },
): Promise<LoadedModel | ModelLoadError> {
  let bytes: Uint8Array;
  let name: string;
  try {
    ({ bytes, name } = await openModelInput(path));
  } catch (err) {
    return { path, error: err instanceof Error ? err.message : String(err) };
  }

  if (bytes.byteLength === 0) {
    return { path, error: 'is empty (0 bytes)' };
  }

  try {
    bytes = new Uint8Array(await unwrapIfcZipView(bytes));
  } catch (err) {
    return { path, error: `could not be unwrapped: ${(err as Error).message}` };
  }

  if (!startsLikeStep(bytes)) {
    return { path, error: 'is not a valid IFC/STEP file' };
  }

  const ambiguity = ambiguityOf(bytes);
  if (ambiguity) return { path, error: `could not be checked. ${OPEN_FILE_REASONS[ambiguity]}` };

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { sourceModelIdentity } = await import('@ifc-lite/cache');
  const sourceFingerprint = sourceModelIdentity(name, bytes);

  const parser = new IfcParser();
  try {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    // Match validate's scanCompletenessWarnings. Schema notices alone are harmless.
    const unread: string[] = [];
    const store = await parser.parseColumnar(arrayBuffer, {
      onDiagnostic(message) {
        if (message.startsWith('scan: ')) unread.push(message.slice(6));
      },
    });
    if (!options?.allowPartialRead && unread.length) return { path, error: `could not be read completely: ${unread.join(' ')}` };
    assertParsedEntities(store, bytes, name); // an unreadable DATA section is an error entry, not a clean model
    store.fileSize = bytes.byteLength;
    return { path, sha256, sourceFingerprint, store };
  } catch (err) {
    return { path, error: `could not be parsed: ${(err as Error).message}` };
  }
}

export interface StructuralCheckResult {
  type: 'structural';
  model: string;
  status: CheckStatus;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  issues: ValidationIssue[];
  error?: string;
}

/** Run the same structural rules `ifc-lite validate` runs. `fail` iff at least one error-severity issue was found, `error` when the rules could not be run on this file. */
export function runStructuralCheck(modelPath: string, store: IfcDataStore): StructuralCheckResult {
  const issues = computeValidationIssues(store);
  const stopped = issues.find(({ rule }) => rule === FILE_NOT_EVALUATED);
  if (stopped) return { type: 'structural', model: modelPath, status: 'error', errorCount: 0, warningCount: 0, infoCount: 0, issues: [], error: stopped.message };
  const errorCount = issues.filter(i => i.severity === 'error').length;
  const warningCount = issues.filter(i => i.severity === 'warning').length;
  const infoCount = issues.filter(i => i.severity === 'info').length;
  return {
    type: 'structural',
    model: modelPath,
    status: errorCount > 0 ? 'fail' : 'pass',
    errorCount,
    warningCount,
    infoCount,
    issues,
  };
}

export interface IdsCheckResult {
  type: 'ids';
  model: string;
  source: string;
  status: CheckStatus;
  totalSpecifications?: number;
  passedSpecifications?: number;
  failedSpecifications?: number;
  notApplicableSpecifications?: number;
  erroredSpecifications?: number;
  totalEntities?: number;
  passedEntities?: number;
  failedEntities?: number;
  error?: string;
}

/**
 * Shape of `bim.ids.validate()`'s real return value that this file needs.
 * `ids.validate` is typed `Promise<unknown>` (the SDK namespace stays
 * decoupled from `@ifc-lite/ids` at compile time), so this is the minimal
 * structural contract this file relies on — kept narrow deliberately so a
 * real shape mismatch (see below on why that bit us before) fails to
 * compile rather than silently reading `undefined` off the wrong field
 * names.
 */
interface IdsSpecificationResult {
  status?: 'pass' | 'fail' | 'not_applicable';
  /** Set when the validator could not evaluate the specification (status is then 'fail'; #7482). */
  error?: string;
  entityResults: Array<{ passed: boolean }>;
  /** Present whenever the specification declares `minOccurs`/`maxOccurs`. */
  cardinalityResult?: {
    actualCount: number;
    minExpected?: number;
    maxExpected?: number | 'unbounded';
  };
}

interface IdsValidateReport {
  specificationResults: IdsSpecificationResult[];
}

/**
 * A specification counts as genuinely evaluated only when its cardinality
 * bound could actually have been violated by SOME entity count, or it
 * checked at least one entity's requirements. `minOccurs="0"` with no
 * finite upper bound (the IDS "optional, if present" cardinality) is
 * satisfied by zero matches for every possible model — no entity count
 * could ever fail it — so treating that as `pass` reports success for a
 * rule that could not possibly have failed and checked nothing. That is
 * distinct from a `maxOccurs="0"` prohibition ("must not exist"), which a
 * nonzero applicable count WOULD have violated, so zero matches there is
 * real evidence, not a vacuous result — `@ifc-lite/ids`'s own corpus fixture
 * `pass-prohibited_specifications_passes_if_the_applicability_does_not_matches.ids`
 * exercises exactly this and must keep reading `pass`.
 */
function isVacuousSpecification(spec: IdsSpecificationResult): boolean {
  if (spec.status === 'not_applicable') return true;
  const c = spec.cardinalityResult;
  if (!c || c.actualCount !== 0) return false;
  return c.minExpected === 0 && (c.maxExpected === undefined || c.maxExpected === 'unbounded');
}

interface IdsReportSummary {
  totalSpecifications: number;
  passedSpecifications: number;
  failedSpecifications: number;
  notApplicableSpecifications: number;
  erroredSpecifications: number;
  totalEntities: number;
  passedEntities: number;
  failedEntities: number;
}

/**
 * Summarize a real `IDSValidationReport` for the delivery checker.
 *
 * This intentionally does NOT call `bim.ids.summarize()` (`@ifc-lite/sdk`)
 * for the specification-level bucketing: that helper defers entirely to
 * the validator's own per-specification `status`, and the validator marks
 * a `minOccurs="0"`/unbounded-`maxOccurs` specification `pass` whenever it
 * matches zero entities (see `isVacuousSpecification` above) — correct IDS
 * semantics for an "optional" clause, but exactly the vacuous-check defect
 * a delivery checker must not fold into `pass`. Entity counts ARE summed
 * directly here for the same reason `bim.ids.summarize()` would need
 * `includePassingEntities: true` to get them right: that option controls
 * whether PASSING entities are even present in `entityResults`, and this
 * file used to call `validate()` with it `false`, which is harmless for the
 * raw validator's own `summary.totalEntitiesChecked` (computed from each
 * specification's `passedCount`/`failedCount`, not from `entityResults`)
 * but would silently undercount any per-entity tally derived from
 * `entityResults` directly, `bim.ids.summarize()` included.
 */
function summarizeIdsReport(report: IdsValidateReport): IdsReportSummary {
  let passedSpecifications = 0;
  let failedSpecifications = 0;
  let notApplicableSpecifications = 0;
  let erroredSpecifications = 0;
  let totalEntities = 0;
  let passedEntities = 0;
  let failedEntities = 0;

  for (const spec of report.specificationResults) {
    for (const entity of spec.entityResults) {
      totalEntities++;
      if (entity.passed) passedEntities++;
      else failedEntities++;
    }

    if (spec.error !== undefined) {
      // Could not be evaluated: its 'fail' status is not a violation.
      erroredSpecifications++;
    } else if (spec.status === 'fail') {
      failedSpecifications++;
    } else if (isVacuousSpecification(spec)) {
      notApplicableSpecifications++;
    } else {
      passedSpecifications++;
    }
  }

  return {
    totalSpecifications: report.specificationResults.length,
    passedSpecifications,
    failedSpecifications,
    notApplicableSpecifications,
    erroredSpecifications,
    totalEntities,
    passedEntities,
    failedEntities,
  };
}

/**
 * Run one IDS rule file against one already-loaded model.
 *
 * `status` is `error` when the IDS file itself could not be read/parsed, or
 * when it declares zero specifications (nothing was actually evaluated —
 * reporting that as `pass` would hide an empty ruleset behind a green
 * check). Otherwise `fail` iff at least one specification failed; a
 * specification whose applicability matched no entities counts as neither
 * pass nor fail (`notApplicableSpecifications`) — if EVERY specification
 * lands there (nothing was definitively satisfied OR violated), the check
 * reports `error` rather than a `pass` that would rest on zero actual
 * evidence. A specification the validator could not evaluate (its `error`
 * set) makes the check `error` too, as an unevaluable rule does in
 * `runRulesCheck`, with the validator's reasons.
 */
export async function runIdsCheck(modelPath: string, store: IfcDataStore, idsPath: string, readText: ReadText = readTextFile): Promise<IdsCheckResult> {
  const base = { type: 'ids' as const, model: modelPath, source: idsPath };

  let idsContent: string;
  try {
    idsContent = await readText(idsPath);
  } catch (err) {
    return { ...base, status: 'error', error: `could not be read: ${(err as Error).message}` };
  }

  const [{ IDSNamespace }, { createDataAccessor }] = await Promise.all([
    import('../namespaces/ids.js'),
    import('@ifc-lite/ids/bridge'),
  ]);
  const ids = new IDSNamespace();
  let idsDoc: unknown;
  try {
    idsDoc = await ids.parse(idsContent);
  } catch (err) {
    return { ...base, status: 'error', error: `could not be parsed: ${(err as Error).message}` };
  }

  const accessor = createDataAccessor(store);
  let report: IdsValidateReport;
  try {
    report = (await ids.validate(idsDoc, {
      accessor,
      modelInfo: { schemaVersion: store.schemaVersion },
      locale: 'en',
      includePassingEntities: true,
    })) as IdsValidateReport;
  } catch (err) {
    return { ...base, status: 'error', error: `validation failed: ${(err as Error).message}` };
  }

  const s = summarizeIdsReport(report);
  if (s.totalSpecifications === 0) {
    return { ...base, status: 'error', error: 'declares zero specifications', ...s };
  }

  if (s.erroredSpecifications > 0) {
    const reasons = report.specificationResults.flatMap(spec => (spec.error !== undefined ? [spec.error] : []));
    const error = `${s.erroredSpecifications} of ${s.totalSpecifications} specification(s) could not be evaluated (${reasons.join('; ')})`;
    return { ...base, status: 'error', ...s, error };
  }

  const evaluated = s.passedSpecifications + s.failedSpecifications;
  const status: CheckStatus = s.failedSpecifications > 0 ? 'fail' : evaluated > 0 ? 'pass' : 'error';

  return {
    ...base,
    status,
    ...s,
    ...(status === 'error' ? { error: 'every specification was not-applicable — nothing was evaluated' } : {}),
  };
}

// `RulesCheckResult` / `runRulesCheck` (the `.rules.json` check, #5138 PR
// 7b) live in `delivery-checks-rules.ts` — split out to stay under the
// module-size cap; re-exported here so existing `from './delivery-checks.js'`
// imports keep working.
export { runRulesCheck, type RulesCheckResult } from './delivery-checks-rules.js';
