/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs the generated TypeScript validator on the rules that no verified program answered. No proof covers it, so
 * a rule that it finds broken, cannot decide or fails on becomes an open check and never a finding. Its silence
 * closes nothing either: a check that a verified program should have made stays open in `openChecks`.
 */

import { getHeapStatistics } from 'node:v8';
import type { NotEvaluated, ValidationFinding } from '../engine/findings.js';
import { checkHeader } from '../engine/header.js';
import { checkInstance, type InstanceCheckCounters } from '../engine/instance-checks.js';
import { checkEntityRules, checkGlobalRules, checkUniqueRules } from '../engine/population-checks.js';
import { withValidationMemo } from '../runtime/access.js';
import { Model, type RecordProvider } from '../runtime/model.js';
import type { Uncovered, UncoveredFamily } from './open-checks.js';
import type { RattleFinding, SourceIndex } from './source-index.js';
import type { RattleAttestation } from './validate.js';

export const ORDINARY_CHECKER = '@ifc-lite/validate';

export interface OrdinaryChecks {
  checker: typeof ORDINARY_CHECKER;
  /**
   * - `complete`: it went through the whole file. `open` rules are listed in `notEvaluated`.
   * - `not-run`: the file has a confirmed defect in its syntax, ids or references, so there is no sound model to check.
   * - `failed`: it stopped, and `notEvaluated` says why.
   */
  status: 'complete' | 'not-run' | 'failed';
  /** The rule families in `attestation.notCovered` that it has a check for. Any other family is open. */
  families: UncoveredFamily[];
  /** Evaluations of rules on values, records or the whole file. */
  evaluations: number;
  /** Entries in `notEvaluated` that come from this checker. */
  open: number;
  milliseconds: number;
}

interface OrdinaryInput {
  index: SourceIndex;
  /** The start of the file up to the end of its HEADER section. */
  header: string;
  findings: readonly RattleFinding[];
  checks: RattleAttestation['checks'];
  /** Rules that `ifc-where` decided or listed as UNKNOWN; undefined when it gave no report. */
  compiled?: ReadonlySet<string>;
  /** The families this checker is asked for. */
  uncovered: readonly Uncovered[];
  /** A defect in syntax, ids or references was found. */
  refused: boolean;
}

/** What the verified programs decide about every record they accept. A different reading here hides the rules that depend on the value. */
const READING_RULES = new Set(['record-syntax', 'unknown-entity', 'attribute-count', 'abstract', 'not-optional', 'derived-in-subtype', 'invalid-derived-marker']);

/** The families that `evaluate` checks. The type asks for an entry when a family is added; `rattle-ordinary.test.ts` then asks for a file that breaks it. */
const CHECKED: Record<UncoveredFamily, true> = {
  'attribute-types': true, 'entity-where': true, 'type-where': true, global: true, header: true, 'wr11-inverse-unique': true,
};

const open = (label: string, reason: string): NotEvaluated => ({ scope: 'schema', owner: ORDINARY_CHECKER, label, reason });

interface Group {
  label: string;
  why: string;
  count: number;
  first: string;
}

function place({ instance, entity, attribute }: Partial<ValidationFinding>, label: string): string {
  if (instance === undefined) return '';
  const where = attribute && attribute !== label ? attribute : entity;
  return `, the first in #${instance}${where ? ` (${where})` : ''}`;
}

/** Part of the limit is the space for new objects, which long-lived records cannot use. */
const HEAP_RESERVE = 64 * 2 ** 20;

/** Node ends the whole process when its heap is full, and the verified answer would be lost with it. The factors are measured, with a margin. */
function requireMemory(bytes: number): void {
  const { heap_size_limit: limit, used_heap_size: used } = getHeapStatistics();
  if (bytes + HEAP_RESERVE <= limit - used) return;
  const mib = (value: number) => Math.round(value / 2 ** 20);
  throw new Error(`the file needs about ${mib(bytes + HEAP_RESERVE)} MiB of memory and ${mib(limit - used)} MiB are free. Raise the limit with NODE_OPTIONS=--max-old-space-size=<MiB>`);
}

function evaluate({ index, header, findings, checks, compiled }: OrdinaryInput): { evaluations: number; open: NotEvaluated[] } {
  const { schema } = index;
  const records: RecordProvider = {
    ids: () => index.rows.map(row => row.id),
    type: id => index.text(index.record(id).keyword).toUpperCase(),
    text: id => {
      const { start, end } = index.record(id).record;
      return index.source.toString('utf8', start, end);
    },
  };
  // `ifc-where` answers for its rules. A single-check program answers for WR11 and for the project count.
  const applies = (rule: string) => !compiled?.has(rule) && !(rule === 'IfcShapeModel.WR11' && checks['shape-wr11'] === 'complete');
  const entities = new Set(index.rows.map(row => index.entityOf(row)));
  const entityRules = [...entities].some(entity => entity?.rules.some(({ declaredBy, rule }) => applies(`${declaredBy}.${rule.label}`)));
  // These follow references through the whole file, so every record has to stay decoded.
  const keepsRecords = checks.inverse !== 'complete' || checks.unique !== 'complete' || entityRules;
  requireMemory(keepsRecords ? index.rows.length * 1500 + index.source.length * 8 : index.rows.length * 250);

  const groups = new Map<string, Group>();
  const add = (label: string, why: string, finding: Partial<ValidationFinding>) => {
    const group = groups.get(`${label}|${why}`);
    if (group) group.count++;
    else groups.set(`${label}|${why}`, { label, why, count: 1, first: place(finding, label) });
  };
  const unknown = (rule: string, instance?: number, entity?: string, attribute?: string) =>
    add(rule, 'cannot decide this rule', { instance, entity, attribute });

  const found: ValidationFinding[] = [];
  const counters: InstanceCheckCounters = { typeRuleEvaluations: 0, unknown, skipInverse: checks.inverse === 'complete' };
  checkHeader(Buffer.from(header, 'latin1').toString('utf8'), found);
  // Without such a rule each record is dropped after its own check, so that a large file still fits in memory.
  const visited = new Model(schema, records);
  withValidationMemo(visited, () => {
    for (const id of visited.ids()) {
      checkInstance(visited, id, found, counters);
      if (!keepsRecords) visited.forget(id);
    }
  });
  const model = keepsRecords ? visited : new Model(schema, records);
  const evaluations = withValidationMemo(model, () => {
    const onEntities = entityRules ? checkEntityRules(model, found, undefined, { applies, unknown }) : 0;
    if (checks.unique !== 'complete') checkUniqueRules(model, found);
    const onFile = checkGlobalRules(model, found, {
      applies: rule => rule !== 'IfcSingleProjectInstance' || checks['single-project'] !== 'complete', unknown,
    });
    return onEntities + onFile + counters.typeRuleEvaluations;
  });

  const confirmed = new Set(findings.map(f => `${f.rule}|${f.instance ?? ''}`));
  const defective = new Set(findings.map(f => f.instance));
  for (const finding of found) {
    const { category, rule, instance, attribute, message } = finding;
    if (confirmed.has(`${rule}|${instance ?? ''}`)) continue;
    if (category === 'evaluation_error') {
      add(rule, `failed on this rule (${message})`, finding);
      continue;
    }
    const reading = READING_RULES.has(rule) ? checks['field-ledger'] === 'complete' : rule === 'invalid-type' && checks['attribute-type'] === 'complete';
    if (reading) {
      if (!defective.has(instance)) add(attribute ?? rule, `does not read this as the verified programs do (${message}), so it did not check the rules on it`, finding);
    } else if (category === 'schema') add(attribute ? `${attribute} (${rule})` : rule, 'finds this broken', finding);
    else add(rule, 'finds this rule broken', finding);
  }
  for (const { owner, label, reason } of schema.rules.unsupported) {
    if (!compiled?.has(`${owner}.${label}`)) add(`${owner}.${label}`, `cannot check this rule (${reason})`, {});
  }
  return {
    evaluations,
    open: [...groups.values()].map(({ label, why, count, first }) => open(label,
      `The ordinary checker ${ORDINARY_CHECKER} ${why}. Places: ${count}${first}. No proof covers this answer, so it is not a confirmed error.`)),
  };
}

/** Adds what it leaves open to `notEvaluated`. A failure of the checker itself is one open entry that names every family it was asked for. */
export function runOrdinaryChecks(input: OrdinaryInput, notEvaluated: NotEvaluated[]): OrdinaryChecks {
  const started = Date.now();
  const families = input.uncovered.map(({ family }) => family).filter(family => Object.hasOwn(CHECKED, family));
  const done = (status: OrdinaryChecks['status'], evaluations: number, entries: NotEvaluated[]): OrdinaryChecks => {
    notEvaluated.push(...entries);
    return { checker: ORDINARY_CHECKER, status, families, evaluations, open: entries.length, milliseconds: Date.now() - started };
  };
  if (input.refused) return done('not-run', 0, []);
  try {
    const { evaluations, open: entries } = evaluate(input);
    const unchecked = input.uncovered.filter(({ family }) => !families.includes(family))
      .map(({ text }) => open(text, 'Neither a verified program nor the ordinary checker checks these rules.'));
    return done('complete', evaluations, [...entries, ...unchecked]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return done('failed', 0, [open(input.uncovered.map(({ text }) => text).join('; '), `The ordinary checker ${ORDINARY_CHECKER} stopped: ${message}`)]);
  }
}
