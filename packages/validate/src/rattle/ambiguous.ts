/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Files with ambiguous characters stay open, and no program runs on them. */

import { AMBIGUITY_REASONS, type Ambiguity } from '@ifc-lite/encoding';
import type { RattleAttestation, RattleCheckStatus, RattleValidationReport } from './validate.js';

/**
 * The report without any answer of a program: nothing is confirmed, and the file is not valid. It names no schema,
 * because the header is read by the same rules and nothing was checked against one.
 */
export function ambiguousReport(because: Ambiguity, attestation: RattleAttestation, started: number): RattleValidationReport {
  const checks = Object.fromEntries(Object.keys(attestation.checks).map(check => [check, 'refused' satisfies RattleCheckStatus])) as RattleAttestation['checks'];
  return {
    schema: 'unsupported', schemaIdentifiers: ['not read, because the file was not checked'], valid: false, findings: [],
    notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: AMBIGUITY_REASONS[because] }],
    attestation: { ...attestation, schemaFamily: null, checks, notCovered: ['every rule, because no verified program ran on this file'] },
    stats: { instances: 0, entityRuleEvaluations: 0, typeRuleEvaluations: 0, milliseconds: Date.now() - started },
  };
}

/** Report when a v0.3.0+ program refuses the file with exit status 65 (`NOT SUPPORTED`). */
export function programUnsupportedReport(attestation: RattleAttestation, started: number): RattleValidationReport {
  const checks = Object.fromEntries(Object.keys(attestation.checks).map(check => [check, 'refused' satisfies RattleCheckStatus])) as RattleAttestation['checks'];
  return {
    schema: 'unsupported', schemaIdentifiers: ['not read, because the verified programs refused the file as unsupported'], valid: false, findings: [],
    notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: 'The verified programs do not support this file (NOT SUPPORTED). The file was therefore not checked.' }],
    attestation: { ...attestation, schemaFamily: null, checks, notCovered: ['every rule, because the verified programs refused the file as unsupported'] },
    stats: { instances: 0, entityRuleEvaluations: 0, typeRuleEvaluations: 0, milliseconds: Date.now() - started },
  };
}
