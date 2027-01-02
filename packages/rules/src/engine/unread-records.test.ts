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
    const unknownMalformed = "#21=IFCA(2 #22=IFCSITE('0Site0000000000000002',$,'S',$,$,$,$,$,$,$,$,$,$,$););";
    const report = await evalRules(makeStep(unknownMalformed), [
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

  it('handles combinator OR groups soundly for mixed and pure ifcType rules', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const unreadSlab = "#999999999998=IFCSLAB('0Slab00000000000000002',$,'Oversized Slab',$,$,$,$,$,$);";
    const mixedOrRule: InformationRule = {
      id: 'r-or-mixed',
      name: 'Wall OR named X',
      applicability: {
        groups: [{ combinator: 'OR', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }, { kind: 'name', op: 'eq', value: 'Wall A' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const typeOrRule: InformationRule = {
      id: 'r-or-types',
      name: 'Wall OR Door',
      applicability: {
        groups: [{ combinator: 'OR', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }, { kind: 'ifcType', values: ['IfcDoor'], op: 'in' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };

    const doorReport = await evalRules(makeStep(unreadDoor), [mixedOrRule, typeOrRule]);
    expect(doorReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(doorReport.specificationResults[1].error).toContain('Specification could not be checked');

    const slabReport = await evalRules(makeStep(unreadSlab), [mixedOrRule, typeOrRule]);
    expect(slabReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(slabReport.specificationResults[1].status).toBe('pass');
    expect(slabReport.specificationResults[1].error).toBeUndefined();
  });

  it('handles notIn, aliased exactClass, and groupBy.universe exactClass accurately', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const notInSuper: InformationRule = {
      id: 'r-notin-super',
      name: 'Not IfcBuildingElement exact',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcBuildingElement'], op: 'notIn' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const notInDoor: InformationRule = {
      id: 'r-notin-door',
      name: 'Not IfcDoor',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcDoor'], op: 'notIn' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const universeExact: InformationRule = {
      id: 'r-universe',
      name: 'Universe ignores exactClass',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }] }],
        authoredAs: 'chips',
      },
      requirement: {
        kind: 'aggregate',
        fn: 'count',
        op: 'gte',
        value: 0,
        groupBy: {
          subject: { kind: 'name' },
          universe: {
            groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcBuildingElement'], op: 'in', exactClass: true }] }],
            authoredAs: 'chips',
          },
        },
      },
    };
    const report = await evalRules(makeStep(unreadDoor), [notInSuper, notInDoor, universeExact]);
    expect(report.specificationResults[0].error).toContain('Specification could not be checked');
    expect(report.specificationResults[1].status).toBe('pass');
    expect(report.specificationResults[1].error).toBeUndefined();
    expect(report.specificationResults[2].error).toContain('Specification could not be checked');

    const unreadStratum = "#999999999997=IFCSOLIDSTRATUM('0Stratum0000000000001',$,'Rock',$,$,$,$,$,$);";
    const exactStratum: InformationRule = {
      id: 'r-exact-stratum',
      name: 'Exact aliased IfcSolidStratum',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcSolidStratum'], op: 'in', exactClass: true }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const stratumReport = await evalRules(makeStep(unreadStratum), [exactStratum]);
    expect(stratumReport.specificationResults[0].error).toContain('Specification could not be checked');
  });

  it('treats unread standalone elements as affecting rules referencing parent', async () => {
    const unreadCurtainWall = [
      "#30=IFCRELAGGREGATES('0RelAgg00000000000001',$,$,$,#1,(#10));",
      "#999999999999=IFCCURTAINWALL('0Curtain0000000000001',$,'CW',$,$,$,$,$,$);",
    ].join('\n');
    const parentInApp: InformationRule = {
      id: 'r-parent-app',
      name: 'Walls in CW parent',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }, { kind: 'parent', op: 'eq', value: 'CW' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const parentInReq: InformationRule = {
      id: 'r-parent-req',
      name: 'Wall parent check',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }] }],
        authoredAs: 'chips',
      },
      requirement: {
        kind: 'element',
        block: {
          groups: [{ combinator: 'AND', rules: [{ kind: 'parent', op: 'ne', value: 'NEVER' }] }],
          authoredAs: 'chips',
        },
      },
    };
    const parentInUnique: InformationRule = {
      id: 'r-parent-unique',
      name: 'Unique parent',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcWall'], op: 'in' }] }],
        authoredAs: 'chips',
      },
      requirement: { kind: 'unique', subject: { kind: 'parent' } },
    };
    const report = await evalRules(makeStep(unreadCurtainWall), [parentInApp, parentInReq, parentInUnique]);
    expect(report.specificationResults[0].error).toContain('Specification could not be checked');
    expect(report.specificationResults[1].error).toContain('Specification could not be checked');
    expect(report.specificationResults[2].error).toContain('Specification could not be checked');
  });

  it('marks non-monotonic aggregate failures as notEvaluated and clears stale cardinalityResult', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const countGte2: InformationRule = makeRule(
      'r-count-gte-2',
      'At least 2 doors',
      ['IfcDoor'],
      { kind: 'aggregate', fn: 'count', op: 'gte', value: 2 },
    );
    const countLte0: InformationRule = makeRule(
      'r-count-lte-0',
      'At most 0 doors',
      ['IfcDoor'],
      { kind: 'aggregate', fn: 'count', op: 'lte', value: 0 },
    );
    const aggReport = await evalRules(makeStep(unreadDoor), [countGte2, countLte0]);
    expect(aggReport.specificationResults[0].status).toBe('fail');
    expect(aggReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(aggReport.specificationResults[1].status).toBe('fail');
    expect(aggReport.specificationResults[1].error).toBeUndefined();

    // 0 readable doors + 1 unread door with maxApplicable: 0 -> cardinalityResult must be undefined, not { passed: true }
    const noReadableDoorsStep = makeStep(unreadDoor).replace("#20=IFCDOOR('0Door00000000000000001',$,'Door A',$,$,$,$,$,$);\n", '');
    const maxZeroRule = makeRule('r-max-zero', 'No doors allowed', ['IfcDoor'], NAME_NONEMPTY, { maxApplicable: 0 });
    const cardReport = await evalRules(noReadableDoorsStep, [maxZeroRule]);
    expect(cardReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(cardReport.specificationResults[0].cardinalityResult).toBeUndefined();
  });

  it('matches non-exact notIn against the grouped effective class (IfcDoorStandardCase -> IfcDoor)', async () => {
    const unreadDoorStd = "#999999999999=IFCDOORSTANDARDCASE('0Door00000000000000002',$,'Std Door',$,$,$,$,$,$);";
    const nonExactNotInStd: InformationRule = {
      id: 'r-notin-std',
      name: 'Non-exact notIn IfcDoorStandardCase still matches grouped IfcDoor',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcDoorStandardCase'], op: 'notIn' }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const exactNotInStd: InformationRule = {
      id: 'r-exact-notin-std',
      name: 'Exact notIn IfcDoorStandardCase excludes IfcDoorStandardCase',
      applicability: {
        groups: [{ combinator: 'AND', rules: [{ kind: 'ifcType', values: ['IfcDoorStandardCase'], op: 'notIn', exactClass: true }] }],
        authoredAs: 'chips',
      },
      requirement: NAME_NONEMPTY,
    };
    const report = await evalRules(makeStep(unreadDoorStd), [nonExactNotInStd, exactNotInStd]);
    expect(report.specificationResults[0].error).toContain('Specification could not be checked');
    expect(report.specificationResults[1].status).toBe('pass');
    expect(report.specificationResults[1].error).toBeUndefined();
  });

  it('keeps definite cardinality and count-aggregate failures unmasked when bounded unread records cannot recover them', async () => {
    const twoDoorsPlusOneUnread = [
      "#21=IFCDOOR('0Door00000000000000002',$,'Door B',$,$,$,$,$,$);",
      "#999999999999=IFCDOOR('0Door00000000000000003',$,'Oversized Door',$,$,$,$,$,$);",
    ].join('\n');
    const countEq1 = makeRule('r-eq-1', 'Exactly 1 door', ['IfcDoor'], { kind: 'aggregate', fn: 'count', op: 'eq', value: 1 });
    const countGte4 = makeRule('r-gte-4', 'At least 4 doors', ['IfcDoor'], { kind: 'aggregate', fn: 'count', op: 'gte', value: 4 });
    const minFourDoors = makeRule('r-min-4', 'Min 4 doors', ['IfcDoor'], NAME_NONEMPTY, { minApplicable: 4 });
    const countEq3 = makeRule('r-eq-3', 'Exactly 3 doors', ['IfcDoor'], { kind: 'aggregate', fn: 'count', op: 'eq', value: 3 });

    const report = await evalRules(makeStep(twoDoorsPlusOneUnread), [countEq1, countGte4, minFourDoors, countEq3]);
    // 2 readable doors > 1: count == 1 is definitely failed even with 1 unread door
    expect(report.specificationResults[0].status).toBe('fail');
    expect(report.specificationResults[0].error).toBeUndefined();
    expect(report.specificationResults[0].notEvaluated).toHaveLength(1);
    // 2 readable + 1 bounded unread = 3 < 4: count >= 4 and minApplicable 4 are definitely failed
    expect(report.specificationResults[1].status).toBe('fail');
    expect(report.specificationResults[1].error).toBeUndefined();
    expect(report.specificationResults[2].status).toBe('fail');
    expect(report.specificationResults[2].error).toBeUndefined();
    // 2 readable + 1 bounded unread = 3 == 3: count == 3 could still recover -> notEvaluated
    expect(report.specificationResults[3].status).toBe('fail');
    expect(report.specificationResults[3].error).toContain('Specification could not be checked');
  });

  it('leaves clean-file rule evaluation errors untouched without synthesizing notEvaluated', async () => {
    const bytes = new TextEncoder().encode(makeStep());
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const ruleSet: RuleSetFile = {
      version: 1,
      name: 'Unresolved target rules',
      targets: { modelFingerprints: ['missing-fingerprint'] },
      rules: [makeRule('r-wall', 'Walls named', ['IfcWall'], NAME_NONEMPTY)],
    };
    const report = await runRuleSet({ ruleSet, models: [{ id: 'm', store }] });
    expect(report.specificationResults[0].error).toBe('no loaded model matches the rule set targets');
    expect(report.specificationResults[0].notEvaluated).toBeUndefined();
  });
});
