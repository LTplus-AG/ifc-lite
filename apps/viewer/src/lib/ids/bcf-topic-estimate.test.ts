/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `estimateIdsBcfTopicCount` must count exactly what the real reporter
 * emits, for every grouping, or the dialog's number and cap warning lie
 * (#5824). Each case below runs `createBCFFromIDSReport` itself with the cap
 * out of the way and compares topic counts.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBCFFromIDSReport, type IDSEntityResultInput, type IDSReportInput, type IDSSpecResultInput } from '@ifc-lite/bcf';
import { estimateIdsBcfTopicCount, type IdsBcfTopicGrouping } from './bcf-topic-estimate.js';

function entity(expressId: number, modelId: string, failingReqs: number, passingReqs = 1): IDSEntityResultInput {
  const req = (status: 'pass' | 'fail', i: number) => ({ status, facetType: 'property', checkedDescription: `req ${i}` });
  return {
    expressId, modelId, entityType: 'IfcWall', entityName: `Wall ${expressId}`, globalId: `guid-${modelId}-${expressId}`,
    passed: failingReqs === 0,
    requirementResults: [
      ...Array.from({ length: failingReqs }, (_, i) => req('fail', i)),
      ...Array.from({ length: passingReqs }, (_, i) => req('pass', failingReqs + i)),
    ],
  };
}

function spec(name: string, status: IDSSpecResultInput['status'], entityResults: IDSEntityResultInput[]): IDSSpecResultInput {
  const failed = entityResults.filter((e) => !e.passed).length;
  return {
    specification: { name }, status, entityResults,
    applicableCount: entityResults.length, passedCount: entityResults.length - failed, failedCount: failed,
    ...(status === 'fail' && entityResults.length === 0
      ? { cardinalityResult: { passed: false, actualCount: 0, minExpected: 1, message: 'required' } }
      : {}),
  };
}

/** Failing, passing, cardinality-only and not-applicable specs, across two models (N models). */
const REPORT: IDSReportInput = {
  title: 'Fixture',
  specificationResults: [
    spec('Walls need fire rating', 'fail', [entity(1, 'A', 2), entity(2, 'A', 1), entity(3, 'A', 0), entity(1, 'B', 3)]),
    spec('Slabs need names', 'pass', [entity(10, 'A', 0), entity(11, 'B', 0)]),
    // The same wall (A:1) failing a SECOND specification: the reporter emits
    // one per-entity topic per (specification, entity), with no dedup.
    spec('Walls need names', 'fail', [entity(1, 'A', 1)]),
    spec('Model has a site', 'fail', []),
    spec('Doors need width', 'not_applicable', []),
  ],
};

const GROUPINGS: IdsBcfTopicGrouping[] = ['per-entity', 'per-specification', 'per-requirement'];

function reporterTopicCount(report: IDSReportInput, topicGrouping: IdsBcfTopicGrouping, includePassingEntities: boolean): number {
  return createBCFFromIDSReport(report, { topicGrouping, includePassingEntities, maxTopics: 1_000_000 }).topics.size;
}

describe('estimateIdsBcfTopicCount (#5824)', () => {
  for (const topicGrouping of GROUPINGS) {
    for (const includePassingEntities of [false, true]) {
      it(`matches the reporter for ${topicGrouping}${includePassingEntities ? ' with passing entities' : ''}`, () => {
        assert.equal(
          estimateIdsBcfTopicCount(REPORT, { topicGrouping, includePassingEntities }),
          reporterTopicCount(REPORT, topicGrouping, includePassingEntities),
        );
      });
    }
  }

  it('counts an entity failing two specifications twice, like the reporter (one topic per spec and entity)', () => {
    // 3 failing entities in spec 1, A:1 again in "Walls need names", 1 cardinality topic.
    assert.equal(estimateIdsBcfTopicCount(REPORT, { topicGrouping: 'per-entity', includePassingEntities: false }), 5);
    assert.equal(reporterTopicCount(REPORT, 'per-entity', false), 5);
  });

  it('shows why per-entity is the wrong default: it scales with the model, per-specification does not', () => {
    const big: IDSReportInput = {
      title: 'Big',
      specificationResults: [spec('Walls need fire rating', 'fail', Array.from({ length: 5000 }, (_, i) => entity(i + 1, 'A', 1)))],
    };
    assert.equal(estimateIdsBcfTopicCount(big, { topicGrouping: 'per-entity', includePassingEntities: false }), 5000);
    assert.equal(estimateIdsBcfTopicCount(big, { topicGrouping: 'per-specification', includePassingEntities: false }), 1);
  });

});

it('counts a single topic for an unreadable specification even with multiple elements (#15686)', () => {
  const row = spec('Width', 'fail', [entity(1, 'A', 2), entity(2, 'A', 1)]);
  const report = { title: 'Test', specificationResults: [{ ...row, error: 'Incomplete',
    notEvaluated: [{ expressId: 1, reason: 'Missing unit' }, { expressId: 2, reason: 'Missing unit' }] }] };
  for (const topicGrouping of GROUPINGS) {
    assert.equal(estimateIdsBcfTopicCount(report, { topicGrouping, includePassingEntities: false }), 1);
    assert.equal(reporterTopicCount(report, topicGrouping, false), 1);
  }
});

it('matches the reporter on mixed unreadable and proven failures across all groupings (#16208)', () => {
  const unreadable = 'Pset_WallCommon.FireRating refers to missing value #9999.';
  const fileGap = 'IfcProject.UnitsInContext refers to missing #999.';
  const missing = 'Property AcousticRating not found in Pset_WallCommon';
  const mixed: IDSReportInput = {
    title: 'Mixed',
    specificationResults: [
      {
        specification: { name: 'Wall fire rating' },
        status: 'fail',
        applicableCount: 3,
        passedCount: 1,
        failedCount: 2,
        notEvaluated: [
          { expressId: 1, reason: unreadable },
          { expressId: null, reason: fileGap },
        ],
        entityResults: [
          // Entity 1: unreadable only (must not count as failing or passing topic)
          {
            expressId: 1, modelId: 'A', entityType: 'IfcWall', entityName: 'Wall 1', globalId: 'guid-A-1',
            passed: false,
            requirementResults: [
              { status: 'fail', facetType: 'property', checkedDescription: 'FireRating', failureReason: unreadable },
              { status: 'fail', facetType: 'property', checkedDescription: 'Length', failureReason: fileGap },
            ],
          },
          // Entity 2: one file-wide unreadable req + one proven failure
          {
            expressId: 2, modelId: 'A', entityType: 'IfcWall', entityName: 'Wall 2', globalId: 'guid-A-2',
            passed: false,
            requirementResults: [
              { status: 'fail', facetType: 'property', checkedDescription: 'Length', failureReason: fileGap },
              { status: 'fail', facetType: 'property', checkedDescription: 'AcousticRating', failureReason: missing },
            ],
          },
          // Entity 3: passing
          entity(3, 'A', 0),
        ],
      },
      // Cardinality definite failure where the only failing entity is unreadable
      {
        specification: { name: 'At least five walls' },
        status: 'fail',
        applicableCount: 1,
        passedCount: 0,
        failedCount: 1,
        notEvaluated: [{ expressId: 10, reason: unreadable }],
        cardinalityResult: { passed: false, actualCount: 1, minExpected: 5, message: 'Expected at least 5, found 1' },
        entityResults: [{
          expressId: 10, modelId: 'A', entityType: 'IfcWall', entityName: 'Wall 10', globalId: 'guid-A-10',
          passed: false,
          requirementResults: [
            { status: 'fail', facetType: 'property', checkedDescription: 'FireRating', failureReason: unreadable },
          ],
        }],
      },
    ],
  };

  for (const topicGrouping of GROUPINGS) {
    for (const includePassingEntities of [false, true]) {
      const expected = reporterTopicCount(mixed, topicGrouping, includePassingEntities);
      assert.equal(
        estimateIdsBcfTopicCount(mixed, { topicGrouping, includePassingEntities }),
        expected,
        `${topicGrouping} includePassing=${includePassingEntities}`,
      );
    }
  }
  // Spec 1: 1 incomplete + 1 proven failure (Wall 2 / AcousticRating).
  // Spec 2: 1 incomplete + 1 cardinality failure.
  assert.equal(estimateIdsBcfTopicCount(mixed, { topicGrouping: 'per-requirement', includePassingEntities: false }), 4);
  assert.equal(estimateIdsBcfTopicCount(mixed, { topicGrouping: 'per-entity', includePassingEntities: false }), 4);
  assert.equal(estimateIdsBcfTopicCount(mixed, { topicGrouping: 'per-entity', includePassingEntities: true }), 5);
  assert.equal(estimateIdsBcfTopicCount(mixed, { topicGrouping: 'per-specification', includePassingEntities: false }), 4);
});

it('does not suppress missing-material failures or passing topics under cardinality failure (#16208)', () => {
  const prefixCollision: IDSReportInput = {
    title: 'Prefix Collision',
    specificationResults: [{
      specification: { name: 'Wall checks' },
      status: 'fail',
      applicableCount: 1,
      passedCount: 0,
      failedCount: 1,
      notEvaluated: [{ expressId: 1, reason: 'No material assigned refers to missing member #994.' }],
      entityResults: [{
        expressId: 1, modelId: 'A', entityType: 'IfcWall', entityName: 'Wall 1', globalId: 'guid-A-1',
        passed: false,
        requirementResults: [
          { status: 'fail', facetType: 'property', checkedDescription: 'Code', failureReason: 'No material assigned refers to missing member #994.' },
          { status: 'fail', facetType: 'material', checkedDescription: 'Material', failureReason: 'No material assigned' },
        ],
      }],
    }],
  };
  for (const topicGrouping of GROUPINGS) {
    assert.equal(estimateIdsBcfTopicCount(prefixCollision, { topicGrouping, includePassingEntities: false }), 2);
    assert.equal(reporterTopicCount(prefixCollision, topicGrouping, false), 2);
  }

  const cardinalityWithPassing: IDSReportInput = {
    title: 'Cardinality With Passing',
    specificationResults: [{
      specification: { name: 'At least five walls' },
      status: 'fail',
      applicableCount: 2,
      passedCount: 1,
      failedCount: 1,
      notEvaluated: [{ expressId: 1, reason: 'Pset_WallCommon.FireRating refers to missing value #9999.' }],
      cardinalityResult: { passed: false, actualCount: 2, minExpected: 5, message: 'Expected at least 5, found 2' },
      entityResults: [
        {
          expressId: 1, modelId: 'A', entityType: 'IfcWall', entityName: 'Wall 1', globalId: 'guid-A-1',
          passed: false,
          requirementResults: [
            { status: 'fail', facetType: 'property', checkedDescription: 'FireRating', failureReason: 'Pset_WallCommon.FireRating refers to missing value #9999.' },
          ],
        },
        entity(2, 'A', 0),
      ],
    }],
  };
  assert.equal(estimateIdsBcfTopicCount(cardinalityWithPassing, { topicGrouping: 'per-entity', includePassingEntities: false }), 2);
  assert.equal(reporterTopicCount(cardinalityWithPassing, 'per-entity', false), 2);
  assert.equal(estimateIdsBcfTopicCount(cardinalityWithPassing, { topicGrouping: 'per-entity', includePassingEntities: true }), 3);
  assert.equal(reporterTopicCount(cardinalityWithPassing, 'per-entity', true), 3);
});
