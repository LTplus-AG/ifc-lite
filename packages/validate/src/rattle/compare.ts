/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Differential test between the generated TypeScript validator and the verified programs. */

import type { ValidationFinding, ValidationReport } from '../engine/findings.js';
import { validateStepText } from '../index.js';
import { Ref } from '../runtime/values.js';
import { isSignPolicy } from './findings.js';
import { readLedger } from './protocol.js';
import type { RattleFinding, SourceIndex } from './source-index.js';
import { runRattle, type RattleOptions, type RattleRun, type RattleValidationReport } from './validate.js';

export interface ValidatorComparison {
  /** No disagreement, and every compared check gave a verdict. Checks that could not run are not compared; see `rattle.notEvaluated`. */
  agrees: boolean;
  /** Findings both validators report. */
  matched: number;
  /** Findings of the verified engine that the TypeScript validator misses. */
  onlyRattle: RattleFinding[];
  /** TypeScript findings on something the verified engine checked and passed. */
  onlyJs: ValidationFinding[];
  /** TypeScript findings where the verified engine reached no verdict of its own. No statement is made about them. */
  outOfScope: ValidationFinding[];
  rattle: RattleValidationReport;
  js: ValidationReport;
}

const LEDGER_RULES = new Set(['abstract', 'attribute-count', 'not-optional', 'derived-in-subtype', 'invalid-derived-marker', 'guid-format']);
const INTEGRITY_RULES = new Set(['record-syntax', 'duplicate-id', 'unknown-entity']);
const AXIS_RULE = /XOR|IfcCrossProduct|(?:Location|Axis|RefDirection)\.Dim|IFCCARTESIANPOINT' IN TYPEOF/;

/** Identity of a finding in either report. A global rule belongs to the population, not to one instance. */
function key(finding: ValidationFinding): string {
  if (finding.category === 'global_rule' || finding.rule === 'record-syntax') return finding.rule;
  return `${finding.rule}|${finding.instance ?? ''}|${finding.attribute ?? ''}`;
}

/**
 * Local placements the engine accepted, with their axis placements and directions.
 * It stops at the first defect of a chain, so a refused chain may hold more of them.
 */
function placementRecords(index: SourceIndex, refused: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  for (const row of index.rows) {
    if (!index.entityOf(row)?.isA('IFCLOCALPLACEMENT') || refused.has(row.id)) continue;
    out.add(row.id);
    const axes = index.attributes(row.id)[1];
    if (!(axes instanceof Ref) || out.has(axes.id)) continue;
    out.add(axes.id);
    for (const value of index.attributes(axes.id)) if (value instanceof Ref) out.add(value.id);
  }
  return out;
}

/** Fields whose sign the ledger checked, as `instance|Entity.Attribute`, and the instances holding one. */
function signedFields(run: RattleRun, index: SourceIndex): Set<string> {
  const out = new Set<string>();
  if (!run.ledger) return out;
  for (const row of readLedger(run.ledger)) {
    const entity = index.entity(row.id);
    row.fields.forEach((field, position) => {
      const attribute = entity.attributes[position];
      if (!attribute) return;
      const ratio = /^IFCPOSITIVERATIOMEASURE\b/i.test(index.text(field));
      if (isSignPolicy(field.policy) || ratio) out.add(`${row.id}|${entity.name}.${attribute.name}`);
    });
  }
  return out;
}

function coverage(run: RattleRun): (finding: ValidationFinding) => boolean {
  const { index, report: { attestation: { checks, placements } } } = run;
  if (!index) return () => false;
  const signed = signedFields(run, index);
  const placed = checks.placement === 'complete' ? placementRecords(index, new Set(placements.errorIds)) : new Set<number>();
  return finding => {
    const { rule, instance = -1 } = finding;
    if (finding.category === 'evaluation_error') return false;
    if (INTEGRITY_RULES.has(rule)) return true;
    if (finding.category === 'unique_rule') return checks.unique === 'complete';
    if (rule === 'inverse-cardinality') return checks.inverse === 'complete';
    if (rule === 'IfcShapeModel.WR11') return checks['shape-wr11'] === 'complete';
    if (rule === 'invalid-type') return checks['attribute-type'] === 'complete';
    if (run.where?.rules.has(rule)) return !run.where.unknown.has(`${rule}|${instance}`);
    if (rule === 'IfcSingleProjectInstance.WR1') return checks['single-project'] === 'complete';
    if (LEDGER_RULES.has(rule)) return checks['field-ledger'] === 'complete';
    const row = index.rows.length && instance >= 0 ? index.record(instance) : undefined;
    const entity = row && index.entityOf(row);
    if (!entity) return false;
    if (finding.category === 'simpletype_rule') {
      return signed.has(`${instance}|${finding.attribute}`) && /^SELF\s*>=?\s*0/.test(finding.message);
    }
    if (finding.category !== 'entity_rule') return false;
    const source = entity.rules.find(({ declaredBy, rule: { label } }) => `${declaredBy}.${label}` === rule)?.rule.source ?? '';
    if (placed.has(instance) && entity.isA('IFCLOCALPLACEMENT')) return /IfcCorrectLocalPlacement/.test(source);
    if (placed.has(instance) && entity.isA('IFCPLACEMENT')) return AXIS_RULE.test(source);
    return entity.attributes.some(({ name }) => signed.has(`${instance}|${entity.name}.${name}`)
      && new RegExp(`\\b${name}\\s*>=?\\s*0`, 'i').test(source));
  };
}

/** Runs both validators on the same bytes and compares them wherever the verified engine reached a verdict. */
export async function compareWithJsValidator(source: Uint8Array | string, options: RattleOptions = {}): Promise<ValidatorComparison> {
  const run = await runRattle(source, options);
  const js = await validateStepText(new TextDecoder().decode(run.source));
  const covered = coverage(run);
  const pending = new Map<string, RattleFinding[]>();
  for (const finding of run.report.findings) {
    const list = pending.get(key(finding));
    if (list) list.push(finding);
    else pending.set(key(finding), [finding]);
  }
  const onlyJs: ValidationFinding[] = [];
  const outOfScope: ValidationFinding[] = [];
  let matched = 0;
  for (const finding of js.findings) {
    if (pending.get(key(finding))?.shift()) matched++;
    else (covered(finding) ? onlyJs : outOfScope).push(finding);
  }
  // The TypeScript validator reports a dangling reference as a value of the wrong type.
  const untyped = new Set(js.findings.filter(f => f.rule === 'invalid-type').map(f => f.instance));
  const onlyRattle = [...pending.values()].flat().filter(f => !(f.rule === 'reference-integrity' && untyped.has(f.instance)));
  return {
    agrees: onlyJs.length === 0 && onlyRattle.length === 0 && !run.undecided,
    matched, onlyRattle, onlyJs, outOfScope, rattle: run.report, js,
  };
}
