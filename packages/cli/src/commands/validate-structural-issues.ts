/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { OPEN_FILE_REASONS, sourceAmbiguity } from '@ifc-lite/encoding';
import { unwrapIfcZipView, validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { computeValidationIssuesAsync, type ValidationIssue } from '@ifc-lite/sdk/headless/read';
import { parseIfcBytes, scanCompletenessWarnings } from '../loader.js';
import { openModelInput, readModelInput } from '../model-input.js';
import { printJson } from '../output.js';

/**
 * Reads and parses the model. Without an answer it has set the exit code and written why: a file that is refused
 * gets `2` with `incompleteExit`, else `1`. A refused file with characters that the checks do not support yet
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
    // Scan the STEP entry only.
    const entry = bytes && await unwrapIfcZipView(bytes).catch(() => /* swallow-ok: keep the original load error below */ undefined);
    const ambiguity = entry && sourceAmbiguity(new Uint8Array(entry));
    if (ambiguity) {
      const message = OPEN_FILE_REASONS[ambiguity], rule = 'file-not-evaluated';
      if (json) printJson({ file: filePath, ...(options.stepBytes ? { status: 'not-evaluated' } : {}), schema: null, entityCount: null, valid: false, errors: 1, warnings: 0, info: 0, issues: [{ severity: 'error', rule, message }] });
      else process.stdout.write(`\n  NOT EVALUATED: ${filePath}\n  Schema: unknown\n  Entities: unknown\n\n  [ERR] ${rule}: ${message}\n\n  1 error(s), 0 warning(s), 0 info\n\n`);
      process.exitCode = 2;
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
  const issues = await computeValidationIssuesAsync(store);
  if (issues.some(issue => issue.rule === 'file-not-evaluated')) return { issues: other ? [] : issues, entityCount: null, banner: 'NOT EVALUATED' };
  const unread = other === 'verified' ? [] : scanCompletenessWarnings(store);
  if (unread.length === 0) return { issues, entityCount: store.entityCount };
  const notRead = unread.map((line): ValidationIssue => ({ severity: 'error', rule: 'records-not-read', message: line.replace(/^scan: /, '') }));
  return { issues: [...notRead, ...issues], entityCount: store.entityCount, banner: 'NOT EVALUATED' };
}
