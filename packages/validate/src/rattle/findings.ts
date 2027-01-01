/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Turns verdict rows of the verified programs into validation findings. */

import type { SchemaRuntime, ResolvedEntity } from '../runtime/schema-runtime.js';
import { readLedger, readRelations, readShapeReport, type LedgerField, type SourceSpan } from './protocol.js';
import { RattleExecutionError } from './run.js';
import type { RattleFinding, SourceIndex } from './source-index.js';

const DERIVED_POLICY = 50;
/** The rule name of a proved field error that this adapter cannot name. Such an error must never get lost. */
const UNNAMED = 'field-ledger';

/** Policies `3` to `6` compare a decimal with zero: strictly for the first two. */
export function isSignPolicy(policy: number): boolean {
  return policy >= 51 && policy <= 54;
}

/** The lower bound at zero that a rule sets for `name`: `SELF > 0`, `{0 <= SELF <= 1}` or `{1 <= SELF <= 12}`, which allows no zero either. */
function lowerBound(source: string, name: string): '>' | '>=' | undefined {
  const direct = new RegExp(`\\b${name}\\s*(>=?)\\s*0(?:\\.0*)?(?![\\d.])`, 'i').exec(source);
  if (direct) return direct[1] as '>' | '>=';
  const range = new RegExp(`^\\{\\s*([01])(?:\\.0*)?\\s*(<=?)\\s*${name}\\b`, 'i').exec(source);
  return range ? (range[1] === '1' || range[2] === '<' ? '>' : '>=') : undefined;
}

/**
 * The EXPRESS rule behind a sign policy: a WHERE rule of the attribute's type, or of an entity that constrains it.
 * Without a match the violation is still proved, so it stays a finding under the name of the check.
 */
function signRule(schema: SchemaRuntime, entity: ResolvedEntity, index: number, policy: number): Pick<RattleFinding, 'category' | 'rule' | 'attribute'> & { violation?: string } {
  const attribute = entity.attributes[index];
  const comparison = policy <= 52 ? '>' : '>=';
  const typeName = attribute.type.k === 'named' ? attribute.type.name.toUpperCase() : '';
  const onType = (schema.typeRules.get(typeName) ?? []).find(({ rule }) => lowerBound(rule.source, 'SELF') === comparison);
  if (onType) {
    return { category: 'simpletype_rule', rule: `${onType.declaredBy}.${onType.rule.label}`, attribute: `${entity.name}.${attribute.name}`, violation: `${onType.rule.source} is FALSE` };
  }
  // IfcCartesianTransformationOperator constrains Scl, Scl2 and Scl3, which are Scale, Scale2 and Scale3 with a positive default.
  const names = [attribute.name, attribute.name.replace(/^Scale(?=[23]?$)/, 'Scl')];
  const onEntity = entity.rules.find(({ rule }) => names.some(name => lowerBound(rule.source, name) === comparison));
  // Like the generated validator, an entity rule names the instance and no attribute.
  if (onEntity) return { category: 'entity_rule', rule: `${onEntity.declaredBy}.${onEntity.rule.label}`, violation: onEntity.rule.source };
  return { category: 'schema', rule: UNNAMED, attribute: `${entity.name}.${attribute.name}` };
}

function fieldFinding(index: SourceIndex, id: number, entity: ResolvedEntity, position: number, field: LedgerField): RattleFinding {
  const { name } = entity.attributes[position];
  const text = index.text(field);
  const base = {
    category: 'schema' as const, instance: id, entity: entity.name, attribute: `${entity.name}.${name}`,
    check: 'field-ledger' as const, span: { start: field.start, end: field.end },
  };
  switch (field.verdict) {
    case 1: return { ...base, rule: 'not-optional', message: `${name} is mandatory in ${entity.name}, but the record leaves it unset ($)` };
    case 2: return field.policy === DERIVED_POLICY
      ? { ...base, rule: 'derived-in-subtype', message: `${name} is derived in ${entity.name}, so this slot must hold *, but it holds ${text.slice(0, 40)}` }
      : { ...base, rule: 'invalid-derived-marker', message: '* used for an attribute that is not derived' };
    case 3: return { ...base, category: 'simpletype_rule', rule: 'IfcPositiveRatioMeasure.WR1', message: `SELF > 0. is FALSE for ${text.slice(0, 80)}` };
    case 4: {
      const { violation, ...rule } = signRule(index.schema, entity, position, field.policy);
      const { attribute: _attribute, ...common } = base;
      const message = violation ? `${violation} for ${name} = ${text.slice(0, 80)}`
        : `${name} must be ${field.policy <= 52 ? 'greater than' : 'at least'} 0, but it is ${text.slice(0, 80)}. This validator does not know the name of the rule`;
      return { ...common, ...rule, message };
    }
    case 5: return { ...base, rule: 'invalid-type', message: `${text.slice(0, 40)} is not a decimal number` };
    case 7: return { ...base, rule: 'guid-format', message: `${text.slice(0, 80)} is not a 22-character IFC GlobalId starting with 0, 1, 2 or 3` };
    // The program could not assess the field, which says nothing about the file.
    case 6: throw new RattleExecutionError(`The field ledger could not assess #${id} ${entity.name}.${name} with its policy ${field.policy}`);
    default: return { ...base, rule: UNNAMED, message: `${name} is ${text.slice(0, 80)}, which the field ledger refuses with verdict ${field.verdict}. This validator does not know that verdict` };
  }
}

export interface LedgerCounts {
  records: number;
  fields: number;
  /** Supplied fields with a failing verdict, including those beyond the declared count. */
  failedFields: number;
  abstract: number;
  wrongArity: number;
  signChecks: number;
}

export function ledgerFindings(index: SourceIndex, report: Buffer, out: RattleFinding[]): LedgerCounts {
  const counts: LedgerCounts = { records: 0, fields: 0, failedFields: 0, abstract: 0, wrongArity: 0, signChecks: 0 };
  const names = [...index.schema.entities.keys()].sort();
  for (const row of readLedger(report)) {
    counts.records++;
    counts.fields += row.fields.length;
    const entity = index.entity(row.id);
    // The report numbers entities. Reject it if its table is not the schema the findings are named with.
    if (names[row.entity] !== entity.upper || row.arity !== entity.attributes.length) {
      throw new RattleExecutionError(`The field ledger's entity table does not match ${index.schema.name} at #${row.id} ${entity.name}`);
    }
    const whole = { instance: row.id, entity: entity.name, category: 'schema' as const, check: 'field-ledger' as const, span: index.record(row.id).record };
    if (row.status & 2) {
      counts.abstract++;
      out.push({ ...whole, rule: 'abstract', message: `${entity.name} is declared ABSTRACT in the schema, so a record must use one of its concrete subtypes instead` });
    }
    if (row.status & 1) {
      counts.wrongArity++;
      out.push({ ...whole, rule: 'attribute-count', message: `${entity.name} has ${row.arity} attributes, the record has ${row.fields.length}` });
    }
    row.fields.forEach((field, position) => {
      if (isSignPolicy(field.policy)) counts.signChecks++;
      if (field.verdict !== 0) counts.failedFields++;
      // Surplus fields are covered by the attribute count.
      if (field.verdict !== 0 && position < row.arity) out.push(fieldFinding(index, row.id, entity, position, field));
    });
  }
  if (counts.records !== index.rows.length) throw new RattleExecutionError(`The field ledger covers ${counts.records} of ${index.rows.length} records`);
  return counts;
}

export function shapeFindings(index: SourceIndex, report: Buffer, out: RattleFinding[]): { checked: number; violations: number } {
  const counts = { checked: 0, violations: 0 };
  for (const { id, counts: [products, maps, aspects], ok } of readShapeReport(report)) {
    counts.checked++;
    if (ok) continue;
    counts.violations++;
    out.push({
      category: 'entity_rule', rule: 'IfcShapeModel.WR11', instance: id, entity: index.entity(id).name,
      check: 'shape-wr11', span: index.record(id).record,
      message: `Exactly one of OfProductRepresentation, RepresentationMap and OfShapeAspect must hold one reference; found ${products}, ${maps} and ${aspects}`,
    });
  }
  return counts;
}

export interface RelationCounts {
  inverse: { rules: number; checked: number; violations: number };
  unique: { rules: number; checked: number; unset: number; violations: number };
}

/** `ifc-rel` numbers its rules in schema order, which is the order of the generated tables. */
export function relationFindings(index: SourceIndex, report: Buffer, out: RattleFinding[]): RelationCounts {
  const entities = index.schema.meta.entities;
  const inverses = entities.flatMap(owner => (owner.inverse ?? []).map(rule => ({ owner: owner.name, rule })));
  const uniques = entities.flatMap(owner => (owner.unique ?? []).map(rule => ({ owner: owner.name, rule })));
  const counts: RelationCounts = {
    inverse: { rules: inverses.length, checked: 0, violations: 0 },
    unique: { rules: uniques.length, checked: 0, unset: 0, violations: 0 },
  };
  const mismatch = (id: number): never => {
    throw new RattleExecutionError(`The relation report does not match the rules of ${index.schema.name} at #${id}`);
  };
  for (const row of readRelations(report)) {
    const declared = (row.kind === 'inverse' ? inverses : uniques)[row.rule];
    const entity = index.entity(row.id);
    if (!declared || !entity.isA(declared.owner.toUpperCase())) return mismatch(row.id);
    if (row.kind === 'inverse') {
      counts.inverse.checked++;
      const { rule } = inverses[row.rule];
      if (row.ok !== (row.count >= rule.low && (rule.high === undefined || row.count <= rule.high))) return mismatch(row.id);
      if (row.ok) continue;
      counts.inverse.violations++;
      out.push({
        category: 'schema', rule: 'inverse-cardinality', instance: row.id, entity: entity.name, attribute: `${entity.name}.${rule.name}`,
        check: 'inverse', span: index.record(row.id).record,
        message: `${rule.name} : ${rule.aggregate ? `${rule.aggregate} [${rule.low}:${rule.high ?? '?'}] OF ` : ''}${rule.entity} FOR ${rule.forAttribute} has ${row.count}`,
      });
      continue;
    }
    if (row.kind === 'unset') {
      counts.unique.unset++;
      continue;
    }
    counts.unique.checked++;
    if (row.ok) continue;
    counts.unique.violations++;
    const { owner, rule } = uniques[row.rule];
    const attributes = rule.attributes.join(', ');
    out.push({
      category: 'unique_rule', rule: `${owner}.${rule.label}`, instance: row.id, entity: entity.name, attribute: `${owner}.${attributes}`,
      check: 'unique', span: index.record(row.id).record,
      message: `${attributes} must be unique; also used by #${row.first}`,
    });
  }
  return counts;
}

export function projectFinding(index: SourceIndex): RattleFinding {
  const projects = index.rows.filter(row => index.text(row.keyword).toUpperCase() === 'IFCPROJECT');
  if (projects.length < 2) throw new RattleExecutionError('ifc-project reports several projects, but ifc-parse lists fewer than two');
  const span: SourceSpan = projects[1].record;
  return {
    category: 'global_rule', rule: 'IfcSingleProjectInstance.WR1', instance: projects[1].id, entity: 'IfcProject', check: 'single-project', span,
    message: `SIZEOF(IfcProject) <= 1 is FALSE: ${projects.map(row => `#${row.id}`).join(', ')}`,
  };
}
