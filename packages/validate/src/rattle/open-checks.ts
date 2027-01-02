/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Names what a run leaves open. A file with an open check or rule is not valid, even without a finding. */

import type { NotEvaluated } from '../engine/findings.js';
import type { ResolvedEntity } from '../runtime/schema-runtime.js';
import { malformedStrings, type EngineReports } from './engine.js';
import type { WhereRules } from './rules.js';
import type { RattleCheck, RattleFinding, SourceIndex } from './source-index.js';
import { foreignByte, openControl, openDirect, showText, stringFault, stringResult } from './strings.js';
import type { RattleAttestation } from './validate.js';

/** One program answers `inverse` and `unique`, so they share a line. */
export const CHECK_LABELS: Record<RattleCheck, string> = {
  integrity: 'syntax, ids and references', 'field-ledger': 'field ledger', 'shape-wr11': 'IfcShapeModel.WR11',
  inverse: 'INVERSE and UNIQUE rules', unique: 'INVERSE and UNIQUE rules', 'single-project': 'IfcSingleProjectInstance.WR1',
  placement: 'local placements', 'entity-where': 'entity WHERE rules', 'attribute-type': 'attribute value types',
};

export const REFUSAL_HINT: Partial<Record<RattleCheck, string>> = {
  'field-ledger': 'The header must hold exactly one FILE_SCHEMA label that the schema tables accept.',
  'shape-wr11': 'A representation list or map does not hold plain references.',
  'entity-where': 'It needs a matching FILE_SCHEMA label, exact attribute counts and an intact rule bundle.',
};

const open = (label: string, reason: string): NotEvaluated => ({ scope: 'schema', owner: 'rattle', label, reason });

/** Reads the state of every check, so that no check can stay open without a line in the report. */
export function openChecks(checks: RattleAttestation['checks'], accounted: ReadonlySet<RattleCheck>, schemaName: string, binDir?: string): NotEvaluated[] {
  const reasons = new Map<string, string>();
  for (const [check, status] of Object.entries(checks) as Array<[RattleCheck, RattleAttestation['checks'][RattleCheck]]>) {
    if (status === 'complete' || accounted.has(check)) continue;
    reasons.set(CHECK_LABELS[check], status === 'unsupported' ? `No verified program checks this for ${schemaName}`
      : status === 'not-installed' ? `The verified program or its rule table is missing in ${binDir}` : `The check ended as ${status}`);
  }
  return [...reasons].map(([label, reason]) => open(label, reason));
}

/** One entry for each rule that applies to the file and has no answer: UNKNOWN from `ifc-where`, or no compiled program. */
export function openRules(index: SourceIndex, { rules }: WhereRules, unknown: ReadonlySet<string>): NotEvaluated[] {
  const records = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, name: string, id: number) => {
    const ids = map.get(name);
    if (ids) ids.push(id);
    else map.set(name, [id]);
  };
  for (const key of unknown) {
    const [name, id] = key.split('|');
    add(records, name, Number(id));
  }
  const compiled = new Set(rules.map(({ name }) => name));
  const missing = new Map<string, number[]>();
  const perEntity = new Map<ResolvedEntity, string[]>();
  for (const { id } of index.rows) {
    const entity = index.entity(id);
    let names = perEntity.get(entity);
    if (!names) perEntity.set(entity, names = entity.rules.map(({ declaredBy, rule }) => `${declaredBy}.${rule.label}`).filter(name => !compiled.has(name)));
    for (const name of names) add(missing, name, id);
  }
  const first = (ids: number[]) => `the first in #${ids[0]}`;
  return [
    ...[...records].map(([name, ids]) => open(name, `UNKNOWN result: ${ids.length}, ${first(ids)}. This is not a confirmed violation.`)),
    ...[...missing].map(([name, ids]) => open(name, `The rule has no compiled program. Records it applies to: ${ids.length}, ${first(ids)}.`)),
  ];
}

/** The rule families that a run can leave outside the verified programs. `ordinary.ts` must check each one, and a test breaks a rule of each. */
export type UncoveredFamily = 'attribute-types' | 'entity-where' | 'type-where' | 'global' | 'header' | 'wr11-inverse-unique';

export interface Uncovered {
  family: UncoveredFamily;
  /** The sentence in `attestation.notCovered`. */
  text: string;
}

/** The defined types of IFC4 and IFC4X3 whose WHERE rules no program checks. The programs check the rules of all number types. */
export const UNCHECKED_TYPES = [
  'IfcBoxAlignment', 'IfcFontStyle', 'IfcFontVariant', 'IfcFontWeight', 'IfcTextAlignment', 'IfcTextDecoration', 'IfcTextTransformation', 'IfcCompoundPlaneAngleMeasure',
];

/** Limits that no program checks. They have no family, because no rule holds them. The ordinary checker sees the first two, nothing sees the STEP format. */
const LENGTH = { text: 'the limit of 255 characters for IfcLabel and IfcIdentifier' };
const EQUAL_TEXTS = { text: 'equal texts with different spelling in a list that allows no repeats' };
const STEP_FORMAT = { text: 'two rules of the STEP format: capital letters in keywords, enumeration items and binary values, and at most 32,769 bytes for one text' };

/** What a file can break without a finding from a verified program. The only source of `attestation.notCovered`. */
export function notCovered(checks: RattleAttestation['checks'], schemaName: string, where: WhereRules | undefined): Array<{ family?: UncoveredFamily; text: string }> {
  const why = (check: RattleCheck) => (checks[check] === 'unsupported' ? '' : ` (${check}: ${checks[check]})`);
  const out: ReturnType<typeof notCovered> = [];
  if (checks['attribute-type'] !== 'complete') out.push({ family: 'attribute-types', text: `attribute value types and aggregate bounds${why('attribute-type')}` });
  const elsewhere = 'IfcShapeModel.WR11, single-attribute sign rules and the local placement rules';
  if (checks['entity-where'] !== 'complete' || !where) out.push({ family: 'entity-where', text: `entity WHERE rules other than ${elsewhere}${why('entity-where')}` });
  // Only a schema without compiled tables, IFC2X3, has no program for these. No file of it can pass, so its limits are not listed one by one.
  if (checks.inverse === 'unsupported') {
    return [...out,
      { family: 'type-where', text: 'defined-type WHERE rules other than sign rules on direct attributes' },
      { family: 'global', text: 'global rules other than IfcSingleProjectInstance' },
      { family: 'header', text: 'FILE_DESCRIPTION and FILE_NAME header attributes' },
      { family: 'wr11-inverse-unique', text: `IfcShapeModel.WR11, INVERSE cardinalities and UNIQUE rules of ${schemaName}` },
    ];
  }
  const types = checks['field-ledger'] === 'complete' && checks['attribute-type'] === 'complete'
    ? `the rules of ${UNCHECKED_TYPES.slice(0, -1).join(', ')} and ${UNCHECKED_TYPES.at(-1)}` : 'defined-type WHERE rules other than sign rules on direct attributes';
  out.push(LENGTH, { family: 'type-where', text: types }, EQUAL_TEXTS, { family: 'global', text: 'the global rule IfcRepresentationContextSameWCS' });
  if (checks['entity-where'] === 'complete' && where?.missing.length) {
    out.push({ family: 'entity-where', text: `the rule${where.missing.length > 1 ? 's' : ''} ${where.missing.join(', ')}` });
  }
  out.push({ family: 'header', text: 'the presence and contents of FILE_DESCRIPTION and FILE_NAME' }, STEP_FORMAT);
  return out;
}

/** The rule families among them, which the ordinary checker is asked for. */
export function uncoveredFamilies(...args: Parameters<typeof notCovered>): Uncovered[] {
  return notCovered(...args).filter((entry): entry is Uncovered => entry.family !== undefined);
}

/** Why the strings are open. `direct`: `ifc-schema-check` / `ifc-certify` rejects characters in UTF-8 and control characters, which we do not count as an error. */
export interface OpenStrings { reasons: string[]; because: 'timed-out' | 'not-installed' | 'no-schema' | 'refused' | 'direct' | 'unnamed' }

/**
 * Reports each malformed string and returns why the strings are not known to follow ISO 10303-21, on every path a schema
 * can take.
 */
export function stringFindings(
  strings: EngineReports['strings'], index: SourceIndex, timeoutMs: number, out: RattleFinding[], program = 'ifc-schema-check',
): OpenStrings | undefined {
  if (!strings) return undefined;
  if (strings === 'timed-out') return { reasons: [`The verified program did not finish within ${timeoutMs} ms`], because: strings };
  if (strings === 'not-installed') return { reasons: ['Only ifc-schema-check (or ifc-certify) checks the strings, and it is not installed'], because: strings };
  if (strings === 'no-schema') return { reasons: ['IFC2X3 needs IFC2X3_TC1.exp; pass it as the EXPRESS schema'], because: strings };
  // Also beside a finding that explains the refusal: nothing else in the report says that the strings were not checked.
  if (strings.status === 2) return { reasons: [`${program} refused the file, and only it checks the strings`], because: 'refused' };
  const { rows, unnamed } = malformedStrings(strings, program);
  // The first text of each kind.
  let direct: string | undefined, control: string | undefined;
  for (const { id, start, end } of rows) {
    const text = index.text({ start, end }), fault = stringFault(text.slice(1, -1));
    if (fault && stringResult(fault, 'DATA') === 'open') {
      if (fault === 'control') control ??= openControl(`#${id}`);
      else direct ??= openDirect(text, `#${id}`);
      continue;
    }
    const entity = index.entityOf(index.record(id));
    out.push({
      category: 'schema', rule: 'string-syntax', instance: id, ...(entity ? { entity: entity.name } : {}), check: 'integrity', span: { start, end },
      message: fault === 'other-encoding' ? foreignByte(text, `#${id}`, start) : `The string at bytes ${start} to ${end} is malformed: ${showText(text)}`,
    });
  }
  const reasons = [direct, control].filter(reason => reason !== undefined);
  if (reasons.length > 0) return { reasons, because: 'direct' };
  return unnamed ? { reasons: [`${program} reports a violation that its report does not name, such as a malformed string escape`], because: 'unnamed' } : undefined;
}
