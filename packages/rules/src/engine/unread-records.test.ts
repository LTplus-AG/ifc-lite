/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcInputError, IfcParser } from '@ifc-lite/parser';
import type { InformationRule, RuleSetFile } from '../rule-set/rule-set.js';
import { runRuleSet } from './rule-engine.js';

function makeStep(extra = ''): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('unread.ifc','2027-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0Project0000000000000a',$,'Proj',$,$,$,$,$,$);",
    "#10=IFCWALL('0Wall00000000000000001',$,'Wall A',$,$,$,$,$,$);",
    "#20=IFCDOOR('0Door00000000000000001',$,'Door A',$,$,$,$,$,$);",
    extra,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].filter(Boolean).join('\n');
}

function makeRule(
  id: string,
  name: string,
  ifcTypes: string[],
  req: InformationRule['requirement'],
  cardinality?: InformationRule['cardinality'],
): InformationRule {
  return {
    id,
    name,
    applicability: {
      groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ifcTypes, op: 'in' }] }],
      authoredAs: 'chips',
    },
    requirement: req,
    ...(cardinality ? { cardinality } : {}),
  };
}

const NAME_NONEMPTY: InformationRule['requirement'] = {
  kind: 'element',
  block: {
    groups: [{ combinator: 'AND', rules: [{ kind: 'name', op: 'ne', value: '' }] }],
    authoredAs: 'chips',
  },
};

const NAME_IMPOSSIBLE: InformationRule['requirement'] = {
  kind: 'element',
  block: {
    groups: [{ combinator: 'AND', rules: [{ kind: 'name', op: 'eq', value: 'NEVER_MATCHES' }] }],
    authoredAs: 'chips',
  },
};

async function evalRules(step: string, rules: InformationRule[]) {
  const bytes = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const ruleSet: RuleSetFile = { version: 1, name: 'Unread Rules', rules };
  return runRuleSet({ ruleSet, models: [{ id: 'm', store }] });
}

describe('rules engine gentle notEvaluated for unread STEP records', () => {
  it('keeps clean files strictly identical with no notEvaluated metadata', async () => {
    const report = await evalRules(makeStep(), [
      makeRule('r-wall', 'Walls named', ['IfcWall'], NAME_NONEMPTY),
      makeRule('r-door', 'Doors named', ['IfcDoor'], NAME_NONEMPTY),
    ]);
    expect(report.summary.passedSpecifications).toBe(2);
    expect(report.summary.failedSpecifications).toBe(0);
    expect(report.summary.notEvaluatedSpecifications).toBeUndefined();
    for (const spec of report.specificationResults) {
      expect(spec.status).toBe('pass');
      expect(spec.notEvaluated).toBeUndefined();
      expect(spec.error).toBeUndefined();
    }
  });

  it('scopes readable unread IfcDoor to IfcDoor and superclass IfcBuildingElement while leaving IfcWall passing and definite failures unmasked', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const report = await evalRules(makeStep(unreadDoor), [
      makeRule('r-wall', 'Walls named', ['IfcWall'], NAME_NONEMPTY),
      makeRule('r-door', 'Doors named', ['IfcDoor'], NAME_NONEMPTY),
      makeRule('r-super', 'BuildingElements named', ['IfcBuildingElement'], NAME_NONEMPTY),
      makeRule('r-door-fail', 'Doors impossible', ['IfcDoor'], NAME_IMPOSSIBLE),
    ]);

    const [wallSpec, doorSpec, superSpec, doorFailSpec] = report.specificationResults;
    expect(wallSpec.status).toBe('pass');
    expect(wallSpec.notEvaluated).toBeUndefined();
    expect(wallSpec.error).toBeUndefined();

    expect(doorSpec.status).toBe('fail');
    expect(doorSpec.error).toContain('Specification could not be checked');
    expect(doorSpec.notEvaluated).toEqual([
      expect.objectContaining({ expressId: 999999999999 }),
    ]);

    expect(superSpec.status).toBe('fail');
    expect(superSpec.error).toContain('Specification could not be checked');
    expect(superSpec.notEvaluated).toHaveLength(1);

    expect(doorFailSpec.status).toBe('fail');
    expect(doorFailSpec.error).toBeUndefined();
    expect(doorFailSpec.notEvaluated).toHaveLength(1);
    expect(report.summary.notEvaluatedSpecifications).toBe(2);
  });

  it('turns missed minApplicable into notEvaluated while keeping exceeded maxApplicable as definite fail', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const report = await evalRules(makeStep(unreadDoor), [
      makeRule('r-min', 'Need 2 doors', ['IfcDoor'], NAME_NONEMPTY, { minApplicable: 2 }),
      makeRule('r-max', 'Max 0 doors', ['IfcDoor'], NAME_NONEMPTY, { maxApplicable: 0 }),
    ]);
    const [minSpec, maxSpec] = report.specificationResults;
    expect(minSpec.status).toBe('fail');
    expect(minSpec.error).toContain('Specification could not be checked');
    expect(maxSpec.status).toBe('fail');
    expect(maxSpec.error).toBeUndefined();
  });

  it('affects all passing rules for auxiliary or unknown-class unread records while keeping definite failures unmasked', async () => {
    const malformed = "#21=IFCDOOR('0Door00000000000000003',$,'NoSemicolon',$,$,$,$,$,$)";
    const report = await evalRules(makeStep(malformed), [
      makeRule('r-wall', 'Walls named', ['IfcWall'], NAME_NONEMPTY),
      makeRule('r-door-fail', 'Doors impossible', ['IfcDoor'], NAME_IMPOSSIBLE),
    ]);
    expect(report.specificationResults[0].status).toBe('fail');
    expect(report.specificationResults[0].error).toContain('Specification could not be checked');
    expect(report.specificationResults[1].status).toBe('fail');
    expect(report.specificationResults[1].error).toBeUndefined();
    expect(report.summary.notEvaluatedSpecifications).toBe(1);
  });

  it('still hard-refuses truly unreadable STEP files with IfcInputError', async () => {
    await expect(
      evalRules(makeStep('/*\0*/'), [makeRule('r-wall', 'Walls named', ['IfcWall'], NAME_NONEMPTY)]),
    ).rejects.toThrow(IfcInputError);
  });
});
