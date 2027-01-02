/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ambiguityOf, OPEN_FILE_REASONS } from '@ifc-lite/encoding';
import { assertParsedEntities, IfcInputError, unwrapIfcZipView, validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { computeValidationIssuesAsync, type ValidationIssue } from '@ifc-lite/sdk/headless/read';
import { parseIfcBytes, scanCompletenessWarnings } from '../loader.js';
import { openModelInput, readModelInput } from '../model-input.js';
import { printJson } from '../output.js';

const STEP_TAG = 'ISO-10303-21';

function matchesStepTag(bytes: Uint8Array, at: number): boolean {
  if (at + STEP_TAG.length > bytes.length) return false;
  for (let k = 0; k < STEP_TAG.length; k++) {
    const b = bytes[at + k];
    const upper = b >= 0x61 && b <= 0x7a ? b - 32 : b;
    if (upper !== STEP_TAG.charCodeAt(k)) return false;
  }
  return true;
}

function skipStepLeadTrivia(bytes: Uint8Array, start: number, allowEmptySlashesBefore: (at: number) => boolean): number {
  let i = start;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x20 || (b >= 0x09 && b <= 0x0d)) { i++; continue; }
    if (b === 0x2f && bytes[i + 1] === 0x2a) {
      if (bytes[i + 2] === 0x2f && allowEmptySlashesBefore(i + 3)) return i + 3;
      i += 2;
      let closed = false;
      while (i < bytes.length) {
        if (bytes[i] === 0x2a) {
          let j = i + 1;
          while (j < bytes.length && (bytes[j] < 0x20 || bytes[j] > 0x7e)) j++;
          if (bytes[j] === 0x2f) { i = j + 1; closed = true; break; }
        }
        i++;
      }
      if (!closed) return -1;
      continue;
    }
    break;
  }
  return i;
}

/** True when `bytes` starts with STEP trivia and `ISO-10303-21;` (any case), excluding binary/XML non-STEP files. */
function looksLikeStepStart(bytes: Uint8Array): boolean {
  const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const tagAt = skipStepLeadTrivia(bytes, start, at => matchesStepTag(bytes, at));
  if (tagAt < 0 || !matchesStepTag(bytes, tagAt)) return false;
  const semiAt = skipStepLeadTrivia(bytes, tagAt + STEP_TAG.length, at => bytes[at] === 0x3b);
  return semiAt >= 0 && bytes[semiAt] === 0x3b;
}

/**
 * Reads and parses the model. Without an answer it has set the exit code and written why: a file that is refused
 * gets `2` with `incompleteExit`, else `1`. A refused STEP file with characters that the checks do not support yet
 * gets the same answer as one that could be parsed, because the refusal may come from them.
 */
export async function loadForValidation(
  filePath: string, json: boolean, options: { incompleteExit: boolean; stepBytes: boolean },
): Promise<{ store: IfcDataStore; stepBytes?: Uint8Array } | undefined> {
  let bytes: Uint8Array | undefined;
  try {
    const input = options.incompleteExit ? await openModelInput(filePath) : await readModelInput(filePath);
    bytes = input.bytes;
    const store = await parseIfcBytes(bytes, input.label);
    // The STEP text itself, which for an .ifczip is not the file on disk.
    return { store, stepBytes: options.stepBytes ? await validateStepInput(bytes, input.label) : undefined };
  } catch (error) {
    // Scan the STEP entry only; keep original non-STEP rejection for binary/XML files.
    const entry = bytes && await unwrapIfcZipView(bytes).catch(() => /* swallow-ok: keep the original load error below */ undefined);
    const entryBytes = entry && new Uint8Array(entry);
    const ambiguity = entryBytes && looksLikeStepStart(entryBytes) ? ambiguityOf(entryBytes) : undefined;
    const emitNotEvaluated = (message: string) => {
      const rule = 'file-not-evaluated';
      if (json) printJson({ file: filePath, ...(options.stepBytes ? { status: 'not-evaluated' } : {}), schema: null, entityCount: null, valid: false, errors: 1, warnings: 0, info: 0, issues: [{ severity: 'error', rule, message }] });
      else process.stdout.write(`\n  NOT EVALUATED: ${filePath}\n  Schema: unknown\n  Entities: unknown\n\n  [ERR] ${rule}: ${message}\n\n  1 error(s), 0 warning(s), 0 info\n\n`);
      process.exitCode = 2;
    };
    if (ambiguity) {
      emitNotEvaluated(OPEN_FILE_REASONS[ambiguity]);
      return undefined;
    }
    const inputCause = error instanceof IfcInputError
      ? error
      : (error instanceof Error && error.cause instanceof IfcInputError ? error.cause : undefined);
    if (!options.incompleteExit && (inputCause?.code === 'TRUNCATED_STEP' || inputCause?.code === 'MISSING_DATA')) {
      emitNotEvaluated(inputCause.message.replace(/^NOT EVALUATED: /, ''));
      return undefined;
    }
    // Only a refused file is answered here. A file that cannot be opened fails as in every other command.
    if (!options.incompleteExit && !(error instanceof Error && error.name === 'IfcBytesRejectedError')) throw error;
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    if (!options.incompleteExit) process.exit(1);
    process.exitCode = 2;
    return undefined;
  }
}

export interface StructuralResult {
  issues: ValidationIssue[];
  /** `null` when the file stays open as a whole: a count would come from a reading that may be wrong. */
  entityCount: number | null;
  /** Set when the file was not read completely. The answer is then neither valid nor invalid (exit code `2`). */
  banner?: 'NOT EVALUATED';
}

/**
 * The structural rules, and whether the file was read completely. `other` names a check that reports a file
 * that stays open as a whole itself; `verified` also reads every record itself.
 */
export async function structuralResult(store: IfcDataStore, other: 'express' | 'verified' | undefined): Promise<StructuralResult> {
  try {
    assertParsedEntities(store, 'check');
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    const message = error.message.replace(/^NOT EVALUATED: /, '');
    const issue: ValidationIssue = { severity: 'error', rule: 'file-not-evaluated', message };
    return { issues: other ? [] : [issue], entityCount: null, banner: 'NOT EVALUATED' };
  }
  const unread = other === 'verified' ? [] : (store.scanWarnings?.length ? store.scanWarnings : scanCompletenessWarnings(store));
  const issues = await computeValidationIssuesAsync(
    store.scanWarnings?.length || store.unreadRecords?.length
      ? { ...store, scanWarnings: undefined, unreadRecords: undefined }
      : store,
  );
  if (issues.some(issue => issue.rule === 'file-not-evaluated')) return { issues: other ? [] : issues, entityCount: null, banner: 'NOT EVALUATED' };
  if (unread.length === 0) return { issues, entityCount: store.entityCount };
  const notRead = unread.map((line): ValidationIssue => ({ severity: 'error', rule: 'records-not-read', message: line.replace(/^(?:scan|refused): /, '') }));
  return { issues: [...notRead, ...issues], entityCount: store.entityCount, banner: 'NOT EVALUATED' };
}
