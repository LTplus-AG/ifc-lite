/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Names the numbered verdicts of `ifc-where` and `ifc-type` and merges them with the findings of the other checks. */

import { typeLabel } from '../engine/instance-checks.js';
import type { ResolvedEntity, ResolvedEntityRule, SchemaRuntime } from '../runtime/schema-runtime.js';
import { readTypeReport, readWhereReport } from './protocol.js';
import { RattleExecutionError } from './run.js';
import type { RattleFinding, SourceIndex } from './source-index.js';

interface WhereRule {
  /** `IfcWall.CorrectPredefinedType`, spelled as in the generated tables. */
  name: string;
  owner: string;
  source: string;
}

export interface WhereRules {
  rules: WhereRule[];
  /** Entity WHERE rules in the schema, compiled or not. */
  total: number;
  /** The names of those without a compiled program. */
  missing: string[];
}

/** Reads `<schema>.where.json`. Every rule must exist in the generated tables under the same owner. */
export function readWhereRules(json: string, schema: SchemaRuntime): WhereRules {
  const bad = (why: string): never => { throw new RattleExecutionError(`The rule list of ifc-where does not match ${schema.name}: ${why}`); };
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (error) {
    return bad(`it is not JSON (${(error as Error).message})`);
  }
  const { schema: name, compiled, total, rules } = (data ?? {}) as { schema?: unknown; compiled?: unknown; total?: unknown; rules?: unknown };
  if (typeof name !== 'string' || name.toUpperCase() !== schema.upperName) return bad(`it is for ${String(name)}`);
  if (!Array.isArray(rules) || compiled !== rules.length || typeof total !== 'number' || total < rules.length) return bad('its rule counts are inconsistent');
  const classes = [...schema.entities.keys()].sort();
  const declared = new Map<string, ResolvedEntityRule>();
  for (const entity of schema.entities.values()) {
    for (const rule of entity.rules) declared.set(`${rule.declaredBy}.${rule.rule.label}`.toUpperCase(), rule);
  }
  const compiledRules = rules.map((entry: { id?: unknown; name?: unknown; ownerClass?: unknown } | null, id) => {
    const rule = declared.get(String(entry?.name).toUpperCase());
    const owner = rule?.declaredBy.toUpperCase();
    if (!rule || !owner || entry?.id !== id || classes[Number(entry.ownerClass) - 1] !== owner) return bad(`rule ${id} is ${String(entry?.name)}`);
    return { name: `${rule.declaredBy}.${rule.rule.label}`, owner, source: rule.rule.source };
  });
  for (const { name: ruleName } of compiledRules) declared.delete(ruleName.toUpperCase());
  return { total, rules: compiledRules, missing: [...declared.values()].map(({ declaredBy, rule }) => `${declaredBy}.${rule.label}`) };
}

export interface WhereCounts {
  whereRulesCompiled: number;
  whereApplications: number;
  /** FALSE verdicts, including those another check reports too. */
  whereFailures: number;
  /** UNKNOWN verdicts. EXPRESS does not count them as violations. */
  whereUnknown: number;
}

export interface WhereResult {
  counts: WhereCounts;
  /** `rule|instance` of every UNKNOWN verdict. */
  unknown: Set<string>;
}

export function whereFindings(index: SourceIndex, { rules }: WhereRules, report: Buffer, out: RattleFinding[]): WhereResult {
  const counts: WhereCounts = { whereRulesCompiled: rules.length, whereApplications: 0, whereFailures: 0, whereUnknown: 0 };
  const unknown = new Set<string>();
  // WR11, the sign rules and the placement rules have checks of their own.
  const reported = new Set(out.filter(f => f.category === 'entity_rule').map(f => `${f.rule}|${f.instance}`));
  for (const { rule: number, id, ok } of readWhereReport(report)) {
    const rule = rules[number];
    const entity = index.entity(id);
    if (!rule || !entity.isA(rule.owner)) throw new RattleExecutionError(`ifc-where applied rule ${number} to #${id} ${entity.name}, which it does not constrain`);
    counts.whereApplications++;
    const key = `${rule.name}|${id}`;
    if (ok === undefined) {
      counts.whereUnknown++;
      unknown.add(key);
    }
    if (ok !== false) continue;
    counts.whereFailures++;
    if (reported.has(key)) continue;
    out.push({
      category: 'entity_rule', rule: rule.name, instance: id, entity: entity.name, check: 'entity-where', span: index.record(id).record,
      message: rule.source,
    });
  }
  const perEntity = new Map<ResolvedEntity, number>();
  let expected = 0;
  for (const { id } of index.rows) {
    const entity = index.entity(id);
    let applicable = perEntity.get(entity);
    if (applicable === undefined) perEntity.set(entity, applicable = rules.filter(rule => entity.isA(rule.owner)).length);
    expected += applicable;
  }
  if (expected !== counts.whereApplications) {
    throw new RattleExecutionError(`ifc-where gave ${counts.whereApplications} verdicts, but its rules apply ${expected} times`);
  }
  return { counts, unknown };
}

/** Ledger verdicts that already report the field failure: unset, misplaced `*`, positive-ratio/sign bounds, not a decimal, not a GlobalId. */
const LEDGER_COVERS_TYPE = new Set([1, 2, 3, 4, 5, 7]);

export interface TypeCounts {
  typeSlotsChecked: number;
  /** Declared slots with a value outside their type, including those another check reports too. */
  typeFailures: number;
}

export function typeFindings(index: SourceIndex, report: Buffer, out: RattleFinding[]): TypeCounts {
  const counts: TypeCounts = { typeSlotsChecked: 0, typeFailures: 0 };
  const names = [...index.schema.entities.keys()].sort();
  const reported = new Set(out.filter(f => f.rule === 'invalid-type').map(f => `${f.instance}|${f.attribute}`));
  let records = 0;
  for (const row of readTypeReport(report)) {
    records++;
    const entity = index.entity(row.id);
    if (names[row.entity] !== entity.upper) {
      throw new RattleExecutionError(`The entity table of ifc-type does not match ${index.schema.name} at #${row.id} ${entity.name}`);
    }
    // The attribute count covers surplus fields.
    entity.attributes.slice(0, row.fields.length).forEach(({ name, type }, position) => {
      const field = row.fields[position];
      counts.typeSlotsChecked++;
      if (field.ok) return;
      counts.typeFailures++;
      const attribute = `${entity.name}.${name}`;
      if (LEDGER_COVERS_TYPE.has(field.ledger) || reported.has(`${row.id}|${attribute}`)) return;
      out.push({
        category: 'schema', rule: 'invalid-type', instance: row.id, entity: entity.name, attribute, check: 'attribute-type',
        span: { start: field.start, end: field.end }, message: `${index.text(field).slice(0, 80)} is not a valid ${typeLabel(type)}`,
      });
    });
  }
  if (records !== index.rows.length) throw new RattleExecutionError(`ifc-type covers ${records} of ${index.rows.length} records`);
  return counts;
}
