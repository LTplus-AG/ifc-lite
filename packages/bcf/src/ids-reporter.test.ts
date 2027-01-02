/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { createBCFFromIDSReport } from './ids-reporter.js';
import type { IDSReportInput, EntityBoundsInput } from './ids-reporter.js';
import { FRAMING_PADDING } from './ids-camera.js';
import { fillMissingSnapshots, isPlaceholderSnapshot, placeholderSnapshotPng } from './placeholder-snapshot.js';
import { writeBCF } from './writer.js';
import { readBCF } from './reader.js';

type Vec3 = { x: number; y: number; z: number };
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const normalize = (v: Vec3): Vec3 => {
  const len = Math.sqrt(dot(v, v));
  return { x: v.x / len, y: v.y / len, z: v.z / len };
};

// ============================================================================
// Test fixtures
// ============================================================================

function createMockReport(overrides?: Partial<IDSReportInput>): IDSReportInput {
  return {
    title: 'Test IDS Report',
    description: 'Test description',
    specificationResults: [
      {
        specification: {
          name: 'Wall Fire Rating',
          description: 'All walls must have fire rating',
        },
        status: 'fail',
        applicableCount: 3,
        passedCount: 1,
        failedCount: 2,
        entityResults: [
          {
            expressId: 100,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Basic Wall:Generic - 200mm',
            globalId: '2O2Fr$t4X7Zf8NOew3FL01',
            passed: false,
            requirementResults: [
              {
                status: 'fail',
                facetType: 'property',
                checkedDescription: 'Property FireRating must exist in Pset_WallCommon',
                failureReason: 'Property set Pset_WallCommon not found',
                actualValue: undefined,
                expectedValue: 'Pset_WallCommon.FireRating',
              },
              {
                status: 'fail',
                facetType: 'attribute',
                checkedDescription: 'Description must be provided',
                failureReason: 'Attribute Description is missing',
                actualValue: undefined,
                expectedValue: 'any value',
              },
            ],
          },
          {
            expressId: 200,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Curtain Wall:Standard',
            globalId: '3P3Gs$u5Y8Ag9OPfx4GM02',
            passed: false,
            requirementResults: [
              {
                status: 'fail',
                facetType: 'property',
                checkedDescription: 'Property FireRating must exist in Pset_WallCommon',
                failureReason: 'Property FireRating not found',
                actualValue: undefined,
                expectedValue: 'Pset_WallCommon.FireRating',
              },
            ],
          },
          {
            expressId: 300,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Fire Wall:REI120',
            globalId: '1A1Br$s3W6Ye7MPex2EK03',
            passed: true,
            requirementResults: [
              {
                status: 'pass',
                facetType: 'property',
                checkedDescription: 'Property FireRating must exist in Pset_WallCommon',
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function createPassingReport(): IDSReportInput {
  return {
    title: 'Passing IDS Report',
    specificationResults: [
      {
        specification: { name: 'Naming Convention' },
        status: 'pass',
        applicableCount: 2,
        passedCount: 2,
        failedCount: 0,
        entityResults: [
          {
            expressId: 10,
            modelId: 'model-1',
            entityType: 'IfcDoor',
            entityName: 'Door A',
            globalId: 'GUID_DOOR_A_00000000001',
            passed: true,
            requirementResults: [
              { status: 'pass', facetType: 'attribute', checkedDescription: 'Name must exist' },
            ],
          },
        ],
      },
    ],
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('IDS BCF Reporter', () => {
  describe('createBCFFromIDSReport', () => {
    it('should create a BCF project with correct metadata', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      expect(project.version).toBe('2.1');
      expect(project.name).toBe('Test IDS Report');
      expect(project.projectId).toBeTruthy();
    });

    it('should allow custom project name and version', () => {
      const report = createMockReport();
      // 3.0 needs bounds: a viewpoint with no camera is refused outright
      // (see "BCF 3.0 camera policy" below), so a bounds-less 3.0 export is
      // no longer a way to check that the version option is honoured.
      const bounds = new Map<string, EntityBoundsInput>([
        ['model-1:100', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }],
        ['model-1:200', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }],
      ]);
      const project = createBCFFromIDSReport(report, {
        projectName: 'Custom Project',
        version: '3.0',
        entityBounds: bounds,
      });

      expect(project.version).toBe('3.0');
      expect(project.name).toBe('Custom Project');
    });
  });

  // ==========================================================================
  // Per-entity grouping (default)
  // ==========================================================================

  describe('per-entity grouping (default)', () => {
    it('should create one topic per failing entity', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      expect(project.topics.size).toBe(2); // 2 failing entities
    });

    it('should not include passing entities by default', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const titles = [...project.topics.values()].map(t => t.title);
      expect(titles).not.toContain(expect.stringContaining('Fire Wall'));
    });

    it('should include passing entities when option is set', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { includePassingEntities: true });

      expect(project.topics.size).toBe(3); // 2 failing + 1 passing
    });

    it('should set correct topic title as EntityType: EntityName', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topics = [...project.topics.values()];
      expect(topics[0].title).toBe('IfcWall: Basic Wall:Generic - 200mm');
      expect(topics[1].title).toBe('IfcWall: Curtain Wall:Standard');
    });

    it('should fall back to expressId when entity has no name', () => {
      const report = createMockReport();
      report.specificationResults[0].entityResults[0].entityName = undefined;
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.title).toBe('IfcWall: #100');
    });

    it('should set topic description with spec info and failure count', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.description).toContain('2 of 2 requirements failed');
      expect(topic.description).toContain('Wall Fire Rating');
      expect(topic.description).toContain('IfcWall');
      expect(topic.description).toContain('2O2Fr$t4X7Zf8NOew3FL01');
    });

    it('should set topic type to Error for failures', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.topicType).toBe('Error');
      expect(topic.topicStatus).toBe('Open');
    });

    it('should set High priority when all requirements fail', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topics = [...project.topics.values()];
      // Entity with 2/2 failures = High
      expect(topics[0].priority).toBe('High');
      // Entity with 1/1 failure = High
      expect(topics[1].priority).toBe('High');
    });

    it('should set Medium priority when some requirements pass', () => {
      const report = createMockReport();
      // Modify entity to have 1 pass + 1 fail (mixed)
      report.specificationResults[0].entityResults[0].requirementResults = [
        {
          status: 'fail',
          facetType: 'property',
          checkedDescription: 'Must have fire rating',
          failureReason: 'Missing property',
        },
        {
          status: 'pass',
          facetType: 'attribute',
          checkedDescription: 'Name must exist',
        },
      ];
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.priority).toBe('Medium');
    });

    it('should set labels with IDS and spec name', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.labels).toEqual(['IDS', 'Wall Fire Rating']);
    });

    it('should create one comment per failed requirement', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topics = [...project.topics.values()];
      // First entity has 2 failed requirements
      expect(topics[0].comments.length).toBe(2);
      // Second entity has 1 failed requirement
      expect(topics[1].comments.length).toBe(1);
    });

    it('should include failure details in comments', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const comment = [...project.topics.values()][0].comments[0];
      expect(comment.comment).toContain('[property]');
      expect(comment.comment).toContain('Property FireRating must exist in Pset_WallCommon');
      expect(comment.comment).toContain('Property set Pset_WallCommon not found');
      expect(comment.comment).toContain('Expected: Pset_WallCommon.FireRating');
    });

    it('should use custom author', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { author: 'tester@example.com' });

      const topic = [...project.topics.values()][0];
      expect(topic.creationAuthor).toBe('tester@example.com');
      expect(topic.comments[0].author).toBe('tester@example.com');
    });

    it.each(['', '   ', '\t\n'])('treats blank author %j as absent and uses the default', (author) => {
      const project = createBCFFromIDSReport(createMockReport(), { author });

      const topic = [...project.topics.values()][0];
      expect(topic.creationAuthor).toBe('ids-validator@ifc-lite');
      expect(topic.comments[0].author).toBe('ids-validator@ifc-lite');
    });

    it('should link comments to viewpoint via viewpointGuid', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.viewpoints.length).toBe(1);
      expect(topic.comments.length).toBe(2);

      const vpGuid = topic.viewpoints[0].guid;
      // Every comment should reference the viewpoint
      for (const comment of topic.comments) {
        expect(comment.viewpointGuid).toBe(vpGuid);
      }
    });

    it('should not set viewpointGuid when entity has no globalId (no viewpoint created)', () => {
      const report = createMockReport();
      report.specificationResults[0].entityResults[0].globalId = undefined;
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.viewpoints.length).toBe(0);
      // Comments should have no viewpointGuid
      for (const comment of topic.comments) {
        expect(comment.viewpointGuid).toBeUndefined();
      }
    });
  });

  // ==========================================================================
  // Viewpoints
  // ==========================================================================

  describe('viewpoints', () => {
    it('should create viewpoint with entity selected', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const topic = [...project.topics.values()][0];
      expect(topic.viewpoints.length).toBe(1);

      const vp = topic.viewpoints[0];
      expect(vp.components?.selection).toHaveLength(1);
      expect(vp.components?.selection?.[0].ifcGuid).toBe('2O2Fr$t4X7Zf8NOew3FL01');
    });

    it('should isolate entity (defaultVisibility=false)', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.components?.visibility?.defaultVisibility).toBe(false);
      expect(vp.components?.visibility?.exceptions).toHaveLength(1);
      expect(vp.components?.visibility?.exceptions?.[0].ifcGuid).toBe('2O2Fr$t4X7Zf8NOew3FL01');
    });

    it('should color failing entity red', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.components?.coloring).toHaveLength(1);
      expect(vp.components?.coloring?.[0].color).toBe('FFFF3333');
      expect(vp.components?.coloring?.[0].components[0].ifcGuid).toBe('2O2Fr$t4X7Zf8NOew3FL01');
    });

    it('should use custom failure color', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { failureColor: 'FF0000FF' });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.components?.coloring?.[0].color).toBe('FF0000FF');
    });

    it('should not have camera set (viewer should zoom-to-fit)', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.perspectiveCamera).toBeUndefined();
      expect(vp.orthogonalCamera).toBeUndefined();
    });
  });

  // ==========================================================================
  // Per-specification grouping
  // ==========================================================================

  describe('per-specification grouping', () => {
    it('should create one topic per failing specification', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      expect(project.topics.size).toBe(1); // 1 failing spec
    });

    it('should title topic with spec name', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      const topic = [...project.topics.values()][0];
      expect(topic.title).toBe('[FAIL] Wall Fire Rating');
    });

    it('should include failing entity count in description', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      const topic = [...project.topics.values()][0];
      expect(topic.description).toContain('2 of 3 entities failed');
    });

    it('should add comments for each failing entity', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      const topic = [...project.topics.values()][0];
      expect(topic.comments.length).toBe(2); // 2 failing entities
    });

    it('should select all failing entities in viewpoint', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.components?.selection).toHaveLength(2);
    });

    it('should link entity comments to viewpoint', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      const topic = [...project.topics.values()][0];
      const vpGuid = topic.viewpoints[0].guid;
      // Entity failure comments should reference the viewpoint
      for (const comment of topic.comments) {
        expect(comment.viewpointGuid).toBe(vpGuid);
      }
    });

    it('should skip passing specifications', () => {
      const report = createPassingReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-specification' });

      expect(project.topics.size).toBe(0);
    });
  });

  // ==========================================================================
  // Per-requirement grouping
  // ==========================================================================

  describe('per-requirement grouping', () => {
    it('should create one topic per (spec, entity, requirement) failure', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' });

      // Entity 1 has 2 failures, Entity 2 has 1 failure = 3 topics
      expect(project.topics.size).toBe(3);
    });

    it('should include failure reason in title', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' });

      const topics = [...project.topics.values()];
      expect(topics[0].title).toContain('Property set Pset_WallCommon not found');
    });

    it('should include spec name in description', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' });

      const topic = [...project.topics.values()][0];
      expect(topic.description).toContain('Wall Fire Rating');
    });

    it('should link comment to viewpoint', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' });

      const topic = [...project.topics.values()][0];
      expect(topic.viewpoints.length).toBe(1);
      expect(topic.comments.length).toBe(1);
      expect(topic.comments[0].viewpointGuid).toBe(topic.viewpoints[0].guid);
    });
  });

  // ==========================================================================
  // Safety caps and edge cases
  // ==========================================================================

  describe('safety and edge cases', () => {
    it('should respect maxTopics limit', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { maxTopics: 1 });

      // 1 real topic (the cap) + 1 synthetic "...and N more" notice topic,
      // the same way MAX_COMMENTS_PER_TOPIC's truncation adds an extra
      // comment rather than dropping the overflow with no trace.
      const topics = [...project.topics.values()];
      expect(topics.length).toBe(2);
      expect(topics.filter((t) => t.topicType !== 'Info').length).toBe(1);
    });

    it('signals maxTopics truncation instead of silently dropping entities (per-entity grouping)', () => {
      // createMockReport() has 2 failing entities (express IDs 100, 200) in
      // its one spec. Capping at 1 topic must not just stop — the comment
      // cap (MAX_COMMENTS_PER_TOPIC) already adds an "...and N more" note
      // when it truncates; the topic cap must do the same, or a real export
      // over 1000+ failures silently drops entities with no trace in the
      // BCF file.
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { maxTopics: 1 });

      const topics = [...project.topics.values()];
      const notice = topics.find((t) => /more/i.test(t.title) || /more/i.test(t.description ?? ''));
      expect(notice, 'expected a truncation-notice topic when maxTopics cuts off remaining entities').toBeDefined();
      expect(notice!.title + (notice!.description ?? '')).toContain('1');
    });

    it('does not silently drop a cardinality-only failure (zero applicable entities) in per-entity grouping', () => {
      // "At least one IfcWindow must exist": a required (minOccurs=1) spec
      // that matched ZERO entities. The validator correctly marks the
      // specification 'fail', but there is no entity to attach a topic to
      // — entityResults is empty. Per-entity grouping (the default) used
      // to iterate only entityResults, so this failure produced no topic
      // at all: a real defect (a required element type entirely missing
      // from the model) was invisible in the exported BCF file while the
      // CLI/JSON summary correctly counted it as a failed specification.
      const report: IDSReportInput = {
        title: 'Cardinality-only failure',
        specificationResults: [
          {
            specification: { name: 'At least one window must exist' },
            status: 'fail',
            applicableCount: 0,
            passedCount: 0,
            failedCount: 0,
            entityResults: [],
            cardinalityResult: {
              passed: false,
              actualCount: 0,
              minExpected: 1,
              message: 'Expected at least 1, found 0',
            },
          },
        ],
      };

      const perEntity = createBCFFromIDSReport(report, { topicGrouping: 'per-entity' });
      expect(perEntity.topics.size, 'per-entity grouping dropped the cardinality-only failure').toBeGreaterThan(0);
      const perEntityTopic = [...perEntity.topics.values()][0];
      expect(perEntityTopic.title).toContain('At least one window must exist');

      const perRequirement = createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' });
      expect(
        perRequirement.topics.size,
        'per-requirement grouping dropped the cardinality-only failure',
      ).toBeGreaterThan(0);
    });

    it('signals maxTopics truncation for per-requirement grouping too', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, { maxTopics: 1, topicGrouping: 'per-requirement' });

      const topics = [...project.topics.values()];
      const notice = topics.find((t) => /more/i.test(t.title) || /more/i.test(t.description ?? ''));
      expect(notice, 'expected a truncation-notice topic when maxTopics cuts off remaining requirement failures').toBeDefined();
    });

    it('should handle empty report', () => {
      const report: IDSReportInput = {
        title: 'Empty',
        specificationResults: [],
      };
      const project = createBCFFromIDSReport(report);

      expect(project.topics.size).toBe(0);
    });

    it('should handle all passing results with default options', () => {
      const report = createPassingReport();
      const project = createBCFFromIDSReport(report);

      expect(project.topics.size).toBe(0); // No failing entities
    });

    it('should handle not_applicable specifications', () => {
      const report: IDSReportInput = {
        title: 'N/A Report',
        specificationResults: [
          {
            specification: { name: 'IFC2X3 Only' },
            status: 'not_applicable',
            applicableCount: 0,
            passedCount: 0,
            failedCount: 0,
            entityResults: [],
          },
        ],
      };
      const project = createBCFFromIDSReport(report);

      expect(project.topics.size).toBe(0);
    });

    it('should generate unique GUIDs for all topics', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const guids = [...project.topics.keys()];
      expect(new Set(guids).size).toBe(guids.length);
    });

    it('should generate unique GUIDs for all viewpoints', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const vpGuids = [...project.topics.values()]
        .flatMap(t => t.viewpoints)
        .map(vp => vp.guid);
      expect(new Set(vpGuids).size).toBe(vpGuids.length);
    });
  });

  // ==========================================================================
  // Camera computation from entity bounds
  // ==========================================================================

  describe('per-entity camera from bounds', () => {
    function createBoundsMap(): Map<string, EntityBoundsInput> {
      const map = new Map<string, EntityBoundsInput>();
      map.set('model-1:100', {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 2, y: 3, z: 1 },
      });
      map.set('model-1:200', {
        min: { x: 5, y: 0, z: 5 },
        max: { x: 7, y: 4, z: 7 },
      });
      return map;
    }

    it('should include perspective camera when entityBounds provided', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, {
        entityBounds: createBoundsMap(),
      });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.perspectiveCamera).toBeDefined();
      expect(vp.perspectiveCamera!.fieldOfView).toBe(60);
    });

    it('should not include camera when entityBounds not provided', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report);

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.perspectiveCamera).toBeUndefined();
    });

    it('should compute camera in BCF Z-up coordinates', () => {
      const report = createMockReport();
      const project = createBCFFromIDSReport(report, {
        entityBounds: createBoundsMap(),
      });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;
      // BCF up vector should be Z-up
      expect(cam.cameraUpVector.z).toBe(1);
      expect(cam.cameraUpVector.x).toBe(0);
      expect(cam.cameraUpVector.y).toBe(0);
    });

    it('should point camera toward entity center', () => {
      // A unit-length check alone can't tell "toward" from "away" — both are
      // unit vectors. Assert the direction actually equals the normalized
      // vector from the (converted) camera position to the (converted)
      // entity center; a sign-flipped direction would point the camera at
      // empty space with every prior assertion here still green.
      const report = createMockReport();
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 2, y: 2, z: 2 },
      });
      const project = createBCFFromIDSReport(report, { entityBounds: bounds });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;

      // Entity center in viewer coords is (1,1,1); converted to BCF Z-up
      // (x, -z, y) per computeCameraFromBounds' documented convention.
      const bcfCenter = { x: 1, y: -1, z: 1 };
      const toCenter = {
        x: bcfCenter.x - cam.cameraViewPoint.x,
        y: bcfCenter.y - cam.cameraViewPoint.y,
        z: bcfCenter.z - cam.cameraViewPoint.z,
      };
      const toCenterLen = Math.sqrt(toCenter.x ** 2 + toCenter.y ** 2 + toCenter.z ** 2);
      expect(toCenterLen).toBeGreaterThan(0);

      expect(cam.cameraDirection.x).toBeCloseTo(toCenter.x / toCenterLen, 5);
      expect(cam.cameraDirection.y).toBeCloseTo(toCenter.y / toCenterLen, 5);
      expect(cam.cameraDirection.z).toBeCloseTo(toCenter.z / toCenterLen, 5);
    });

    it('should position camera away from entity center', () => {
      const report = createMockReport();
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 2, y: 2, z: 2 },
      });
      const project = createBCFFromIDSReport(report, { entityBounds: bounds });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;
      // Camera should be displaced from entity center (BCF center would be at x=1, y=-1, z=1)
      const distFromCenter = Math.sqrt(
        (cam.cameraViewPoint.x - 1) ** 2 +
        (cam.cameraViewPoint.y - (-1)) ** 2 +
        (cam.cameraViewPoint.z - 1) ** 2,
      );
      // Should be significantly away from center (distance > entity max size)
      expect(distFromCenter).toBeGreaterThan(2);
    });

    it('should skip camera for entities without bounds', () => {
      const report = createMockReport();
      const bounds = new Map<string, EntityBoundsInput>();
      // Only provide bounds for entity 100, not 200
      bounds.set('model-1:100', {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 2, y: 2, z: 2 },
      });
      const project = createBCFFromIDSReport(report, { entityBounds: bounds });

      const topics = [...project.topics.values()];
      expect(topics[0].viewpoints[0].perspectiveCamera).toBeDefined();
      expect(topics[1].viewpoints[0].perspectiveCamera).toBeUndefined();
    });
  });

  // ==========================================================================
  // Snapshot support
  // ==========================================================================

  describe('snapshot support', () => {
    it('should attach snapshots when entitySnapshots provided', () => {
      const report = createMockReport();
      const snapshots = new Map<string, string>();
      snapshots.set('model-1:100', 'data:image/png;base64,iVBOR...');

      const project = createBCFFromIDSReport(report, { entitySnapshots: snapshots });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.snapshot).toBe('data:image/png;base64,iVBOR...');
    });

    it('gives entities without a snapshot the placeholder PNG (#7974)', () => {
      const report = createMockReport();
      const snapshots = new Map<string, string>();
      // Only snapshot for entity 100
      snapshots.set('model-1:100', 'data:image/png;base64,AAAA');

      const project = createBCFFromIDSReport(report, { entitySnapshots: snapshots });

      const topics = [...project.topics.values()];
      expect(topics[0].viewpoints[0].snapshot).toBe('data:image/png;base64,AAAA');
      expect(topics[0].viewpoints[0].snapshotData).toBeUndefined();
      expect(topics[1].viewpoints[0].snapshot).toBeUndefined();
      expect(topics[1].viewpoints[0].snapshotData).toEqual(placeholderSnapshotPng());
      expect(isPlaceholderSnapshot(topics[0].viewpoints[0])).toBe(false);
      expect(isPlaceholderSnapshot(topics[1].viewpoints[0])).toBe(true);
    });

    it('should support both bounds and snapshots together', () => {
      const report = createMockReport();
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });

      const snapshots = new Map<string, string>();
      snapshots.set('model-1:100', 'data:image/png;base64,BBBB');

      const project = createBCFFromIDSReport(report, { entityBounds: bounds, entitySnapshots: snapshots });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.perspectiveCamera).toBeDefined();
      expect(vp.snapshot).toBe('data:image/png;base64,BBBB');
    });
  });

  it('replaces empty or unusable snapshots with the placeholder (#7974)', () => {
    const unusable = [
      { snapshotData: new Uint8Array() },
      { snapshot: 'data:image/png;base64,' },
      { snapshot: 'data:image/png;base64,%%%' },
    ];
    for (const image of unusable) {
      const project = createBCFFromIDSReport(createMockReport(), { topicGrouping: 'per-specification' });
      const viewpoint = [...project.topics.values()][0].viewpoints[0];
      delete viewpoint.snapshotData;
      Object.assign(viewpoint, image);
      expect(fillMissingSnapshots(project)).toBe(1);
      expect(viewpoint.snapshotData).toEqual(placeholderSnapshotPng());
    }
  });

  // BIMcollab Zoom (Windows) reports "no viewpoint to zoom to" for any
  // viewpoint written without a <Snapshot>, camera or not (#7974).
  describe('every exported viewpoint carries a snapshot (#7974)', () => {
    for (const topicGrouping of ['per-entity', 'per-specification', 'per-requirement'] as const) {
      it(`writes a snapshot for each ${topicGrouping} viewpoint`, async () => {
        const project = createBCFFromIDSReport(createMockReport(), { topicGrouping });
        const read = await readBCF(await writeBCF(project));
        const viewpoints = [...read.topics.values()].flatMap(topic => topic.viewpoints);
        expect(viewpoints.length).toBeGreaterThan(0);
        for (const viewpoint of viewpoints) {
          expect(viewpoint.snapshotData?.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
          expect(isPlaceholderSnapshot(viewpoint)).toBe(true);
        }
      });
    }
  });

  // ==========================================================================
  // BCF 3.0 writability (#3849)
  // ==========================================================================

  describe('BCF 3.0 camera policy', () => {
    function boundsFor(...keys: string[]): Map<string, EntityBoundsInput> {
      const map = new Map<string, EntityBoundsInput>();
      for (const key of keys) {
        map.set(key, { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 3, z: 1 } });
      }
      return map;
    }

    it('gives every computed camera the default 16/9 aspect ratio', () => {
      const project = createBCFFromIDSReport(createMockReport(), {
        version: '3.0',
        entityBounds: boundsFor('model-1:100', 'model-1:200'),
      });

      const cameras = [...project.topics.values()]
        .flatMap(t => t.viewpoints)
        .map(vp => vp.perspectiveCamera);
      expect(cameras.length).toBeGreaterThan(0);
      for (const cam of cameras) {
        expect(cam?.aspectRatio).toBeCloseTo(16 / 9, 12);
      }
    });

    it('honours an explicit aspectRatio option', () => {
      const project = createBCFFromIDSReport(createMockReport(), {
        version: '3.0',
        aspectRatio: 4 / 3,
        entityBounds: boundsFor('model-1:100', 'model-1:200'),
      });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;
      expect(cam.aspectRatio).toBeCloseTo(4 / 3, 12);
    });

    it('sets the aspect ratio on 2.1 cameras too (the writer just omits it)', () => {
      const project = createBCFFromIDSReport(createMockReport(), {
        entityBounds: boundsFor('model-1:100'),
      });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;
      expect(cam.aspectRatio).toBeCloseTo(16 / 9, 12);
    });

    it('refuses a 3.0 report with no entityBounds, naming the topic', () => {
      let thrown: Error | undefined;
      try {
        createBCFFromIDSReport(createMockReport(), { version: '3.0' });
      } catch (e) {
        thrown = e as Error;
      }
      expect(thrown).toBeDefined();
      // The topic the caller has to act on, not just "a viewpoint".
      expect(thrown!.message).toContain('IfcWall: Basic Wall:Generic - 200mm');
      expect(thrown!.message).toContain('entityBounds');
      expect(thrown!.message).toContain('BCF 3.0');
    });

    it('refuses when bounds cover only some of the failing entities', () => {
      expect(() =>
        createBCFFromIDSReport(createMockReport(), {
          version: '3.0',
          entityBounds: boundsFor('model-1:100'),
        }),
      ).toThrow(/IfcWall: Curtain Wall:Standard/);
    });

    it('leaves 2.1 reports without bounds alone', () => {
      const project = createBCFFromIDSReport(createMockReport());
      expect(project.topics.size).toBeGreaterThan(0);
    });

    it('frames the union of the failing entities in per-specification grouping', () => {
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });
      bounds.set('model-1:200', { min: { x: 10, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } });

      const project = createBCFFromIDSReport(createMockReport(), {
        version: '3.0',
        topicGrouping: 'per-specification',
        entityBounds: bounds,
      });

      const cam = [...project.topics.values()][0].viewpoints[0].perspectiveCamera!;
      expect(cam.aspectRatio).toBeCloseTo(16 / 9, 12);
      // Union spans x 0..11, so the camera sits far enough out to frame 11
      // units, not the 1-unit box of either entity on its own.
      const centerX = 5.5;
      expect(cam.cameraViewPoint.x).toBeGreaterThan(centerX + 5);
    });

    it('refuses per-specification grouping when only some entities have bounds', () => {
      // The viewpoint frames every failing entity at once, so a partial union
      // is a frame that silently leaves the uncovered entity off screen.
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });

      expect(() =>
        createBCFFromIDSReport(createMockReport(), {
          version: '3.0',
          topicGrouping: 'per-specification',
          entityBounds: bounds,
        }),
      ).toThrow(/entityBounds/);
    });

    it('leaves the per-specification camera unset when bounds are partial', () => {
      const bounds = new Map<string, EntityBoundsInput>();
      bounds.set('model-1:100', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });

      const project = createBCFFromIDSReport(createMockReport(), {
        topicGrouping: 'per-specification',
        entityBounds: bounds,
      });

      const vp = [...project.topics.values()][0].viewpoints[0];
      expect(vp.perspectiveCamera).toBeUndefined();
    });

    for (const bad of [0, Number.NaN, -2, Number.POSITIVE_INFINITY]) {
      it(`refuses aspectRatio ${bad} at the option boundary`, () => {
        let thrown: Error | undefined;
        try {
          createBCFFromIDSReport(createMockReport(), {
            version: '3.0',
            aspectRatio: bad,
            entityBounds: boundsFor('model-1:100', 'model-1:200'),
          });
        } catch (e) {
          thrown = e as Error;
        }
        expect(thrown).toBeDefined();
        // Named at the option the caller passed, not at a generated viewpoint
        // GUID deep inside writeBCF.
        expect(thrown!.message).toContain('aspectRatio');
        expect(thrown!.message).toContain(String(bad));
      });
    }

    it('refuses a bad aspectRatio for 2.1 too, where it is never written', () => {
      // 2.1 emits no AspectRatio, but the option is still a number the caller
      // got wrong, and it is what a later 3.0 re-export would carry.
      expect(() =>
        createBCFFromIDSReport(createMockReport(), { aspectRatio: 0 }),
      ).toThrow(/aspectRatio/);
    });

    /**
     * Every corner of `box` sits inside the frustum `cam` describes.
     *
     * The check is done from the camera's OWN direction, up vector and
     * `fieldOfView` rather than from the numbers that produced them, so a
     * framing that agrees with itself but not with the geometry still fails.
     */
    function cornerFills(
      cam: NonNullable<ReturnType<typeof perspectiveCameraOf>>,
      box: EntityBoundsInput,
      aspectRatio: number,
    ): { label: string; fill: number }[] {
      // BCF FieldOfView is the VERTICAL angle; the horizontal one follows
      // from the aspect ratio.
      const halfV = (cam.fieldOfView * Math.PI) / 360;
      const halfH = Math.atan(aspectRatio * Math.tan(halfV));

      const d = cam.cameraDirection;
      const right = normalize(cross(d, cam.cameraUpVector));
      const up = cross(right, d);

      const fills: { label: string; fill: number }[] = [];
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            // Viewer (x, y, z) -> BCF (x, -z, y), the reporter's convention.
            const v = {
              x: x - cam.cameraViewPoint.x,
              y: -z - cam.cameraViewPoint.y,
              z: y - cam.cameraViewPoint.z,
            };
            const depth = dot(v, d);
            if (depth <= 0) {
              fills.push({ label: `(${x}, ${y}, ${z}) behind the camera`, fill: Infinity });
              continue;
            }
            const h = Math.abs(dot(v, right)) / depth / Math.tan(halfH);
            const vt = Math.abs(dot(v, up)) / depth / Math.tan(halfV);
            fills.push({
              label: `(${x}, ${y}, ${z}) h=${h.toFixed(3)} v=${vt.toFixed(3)}`,
              fill: Math.max(h, vt),
            });
          }
        }
      }
      return fills;
    }

    /** The corners that miss the frustum, labelled with how far they miss by. */
    function cornersOutsideFrustum(
      cam: NonNullable<ReturnType<typeof perspectiveCameraOf>>,
      box: EntityBoundsInput,
      aspectRatio: number,
    ): string[] {
      return cornerFills(cam, box, aspectRatio)
        .filter(corner => corner.fill > 1)
        .map(corner => corner.label);
    }

    /** How much of the frustum the worst corner fills; 1 is exactly the edge. */
    function worstCornerFill(
      cam: NonNullable<ReturnType<typeof perspectiveCameraOf>>,
      box: EntityBoundsInput,
      aspectRatio: number,
    ): number {
      return Math.max(...cornerFills(cam, box, aspectRatio).map(corner => corner.fill));
    }

    /**
     * The same camera with the framing padding taken back out.
     *
     * `cornersOutsideFrustum` is monotone in distance -- a camera parked twice
     * as far away passes it too -- so on its own it cannot tell a fit from an
     * over-frame. Pulling the standoff back to the unpadded fit and finding
     * the worst corner exactly ON the edge is what pins the fit as tight.
     *
     * `FRAMING_PADDING` is imported rather than copied, so changing the
     * padding does not fail twelve tests that assert nothing about it.
     */
    function withoutPadding(
      cam: NonNullable<ReturnType<typeof perspectiveCameraOf>>,
      box: EntityBoundsInput,
    ): NonNullable<ReturnType<typeof perspectiveCameraOf>> {
      // Box centre in BCF coords, the point the camera stands off from.
      const centre = {
        x: (box.min.x + box.max.x) / 2,
        y: -(box.min.z + box.max.z) / 2,
        z: (box.min.y + box.max.y) / 2,
      };
      return {
        ...cam,
        cameraViewPoint: {
          x: centre.x + (cam.cameraViewPoint.x - centre.x) / FRAMING_PADDING,
          y: centre.y + (cam.cameraViewPoint.y - centre.y) / FRAMING_PADDING,
          z: centre.z + (cam.cameraViewPoint.z - centre.z) / FRAMING_PADDING,
        },
      };
    }

    function perspectiveCameraOf(project: ReturnType<typeof createBCFFromIDSReport>) {
      return [...project.topics.values()][0].viewpoints[0].perspectiveCamera;
    }

    function frameOneBox(box: EntityBoundsInput, aspectRatio: number) {
      return createBCFFromIDSReport(createMockReport(), {
        version: '3.0',
        aspectRatio,
        entityBounds: new Map<string, EntityBoundsInput>([
          ['model-1:100', box],
          ['model-1:200', box],
        ]),
      });
    }

    // Every corner of each box, at the three aspect ratios a report is
    // realistically written at. Framing off the vertical half-angle alone
    // cropped a wide box at a portrait ratio (#3864); framing off the largest
    // SIDE cropped a cube at any ratio, because down the isometric axis a box
    // projects wider than any of its sides (#3882).
    const CORNER_FIT_BOXES: ReadonlyArray<readonly [string, EntityBoundsInput]> = [
      ['a unit cube', { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }],
      ['a wide box', { min: { x: -6, y: -0.25, z: -0.25 }, max: { x: 6, y: 0.25, z: 0.25 } }],
      ['a tall box', { min: { x: -0.25, y: -6, z: -0.25 }, max: { x: 0.25, y: 6, z: 0.25 } }],
      ['a flat wide slab', { min: { x: -3, y: -0.5, z: -3 }, max: { x: 3, y: 0.5, z: 3 } }],
    ];

    for (const [aspectName, aspectRatio] of [
      ['16/9', 16 / 9],
      ['1/1', 1],
      ['9/16', 9 / 16],
    ] as const) {
      for (const [boxName, box] of CORNER_FIT_BOXES) {
        it(`fits every corner of ${boxName} inside the frustum at ${aspectName}`, () => {
          const cam = perspectiveCameraOf(frameOneBox(box, aspectRatio))!;
          expect(cornersOutsideFrustum(cam, box, aspectRatio)).toEqual([]);
        });

        it(`frames ${boxName} tightly at ${aspectName}, not merely from far away`, () => {
          // Take the padding back out: the fit is the SMALLEST standoff that
          // works, so the worst corner then sits exactly on the frustum edge.
          const cam = perspectiveCameraOf(frameOneBox(box, aspectRatio))!;
          expect(worstCornerFill(withoutPadding(cam, box), box, aspectRatio))
            .toBeCloseTo(1, 9);
        });
      }
    }

    it('stands a degenerate box off rather than sitting inside it', () => {
      // A point fits the frustum at every distance including zero, so the
      // corner walk returns 0 and only the floor keeps the camera out of the
      // entity. Nothing else in this suite exercises that branch.
      const point: EntityBoundsInput = {
        min: { x: 3, y: 4, z: 5 },
        max: { x: 3, y: 4, z: 5 },
      };
      const cam = perspectiveCameraOf(frameOneBox(point, 16 / 9))!;

      // BCF centre of the point is (3, -5, 4).
      const standoff = Math.sqrt(
        (cam.cameraViewPoint.x - 3) ** 2 +
        (cam.cameraViewPoint.y - -5) ** 2 +
        (cam.cameraViewPoint.z - 4) ** 2,
      );
      expect(standoff).toBeCloseTo(0.1 * FRAMING_PADDING, 9);
    });

    it('does not move the camera at all for a 16/9 cube', () => {
      // A cube's projection down the isometric axis is taller than it is
      // wide, so the VERTICAL half-angle binds at 16/9 and at 1/1 alike, and
      // the wider horizontal angle at 16/9 changes nothing. Pins that a
      // landscape export of a cube frames exactly as a square one does.
      const box: EntityBoundsInput = { min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 2, z: 2 } };
      const wide = perspectiveCameraOf(frameOneBox(box, 16 / 9))!;
      const square = perspectiveCameraOf(frameOneBox(box, 1))!;

      expect(wide.cameraViewPoint).toEqual(square.cameraViewPoint);
    });

    it('refuses a 3.0 per-requirement report with no bounds', () => {
      expect(() =>
        createBCFFromIDSReport(createMockReport(), {
          version: '3.0',
          topicGrouping: 'per-requirement',
        }),
      ).toThrow(/BCF 3\.0/);
    });
  });
});

it.each(['per-entity', 'per-specification', 'per-requirement'] as const)(
  'groups unreadable IDS checks in one topic per rule with %s grouping (#15686)', topicGrouping => {
    const report = createMockReport();
    Object.assign(report.specificationResults[0], {
      error: 'Specification could not be checked.',
      notEvaluated: [{ expressId: 100, reason: 'Missing #994' }, { expressId: 200, reason: 'Missing #995' }],
    });
    const topics = [...createBCFFromIDSReport(report, { topicGrouping }).topics.values()];
    expect(topics).toHaveLength(1);
    expect(topics[0].title).toContain('could not be checked');
    expect(topics[0].description).toContain('#994');
    expect(topics[0].description).toContain('#995');
  });

describe('mixed unreadable and proven IDS failures (#16208)', () => {
  const UNREADABLE_FIRE = 'Pset_WallCommon.FireRating refers to missing value #9999.';
  const UNREADABLE_LOAD = 'Pset_WallCommon.LoadBearing refers to missing value #9998.';
  const MISSING_ACOUSTIC = 'Property AcousticRating not found in Pset_WallCommon';
  const MISSING_UNITS = 'IfcProject.UnitsInContext refers to missing #999.';

  function mixedSameEntityReport(): IDSReportInput {
    return {
      title: 'Mixed Same Entity',
      specificationResults: [{
        specification: { name: 'Wall fire rating' },
        status: 'fail',
        applicableCount: 1,
        passedCount: 0,
        failedCount: 1,
        notEvaluated: [{ expressId: 100, reason: UNREADABLE_FIRE }],
        entityResults: [{
          expressId: 100,
          modelId: 'model-1',
          entityType: 'IfcWall',
          entityName: 'Wall A',
          globalId: '2O2Fr$t4X7Zf8NOew3FL01',
          passed: false,
          requirementResults: [
            {
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
              failureReason: UNREADABLE_FIRE,
            },
            {
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.AcousticRating must exist',
              failureReason: MISSING_ACOUSTIC,
            },
          ],
        }],
      }],
    };
  }

  function mixedSplitEntityReport(): IDSReportInput {
    return {
      title: 'Mixed Split Entities',
      specificationResults: [{
        specification: { name: 'Wall fire rating' },
        status: 'fail',
        applicableCount: 3,
        passedCount: 1,
        failedCount: 2,
        notEvaluated: [{ expressId: 100, reason: UNREADABLE_FIRE }],
        entityResults: [
          {
            expressId: 100,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Unreadable Wall',
            globalId: '2O2Fr$t4X7Zf8NOew3FL01',
            passed: false,
            requirementResults: [{
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
              failureReason: UNREADABLE_FIRE,
            }],
          },
          {
            expressId: 200,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Broken Wall',
            globalId: '3P3Gs$u5Y8Ag9OPfx4GM02',
            passed: false,
            requirementResults: [{
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
              failureReason: MISSING_ACOUSTIC,
            }],
          },
          {
            expressId: 300,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Clean Wall',
            globalId: '1A1Br$s3W6Ye7MPex2EK03',
            passed: true,
            requirementResults: [{
              status: 'pass',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
            }],
          },
        ],
      }],
    };
  }

  it('per-requirement emits failure topics only for proven violations, never unreadable requirements', () => {
    const topics = [...createBCFFromIDSReport(mixedSameEntityReport(), { topicGrouping: 'per-requirement' }).topics.values()];
    expect(topics).toHaveLength(2);
    expect(topics[0].topicType).toBe('Info');
    expect(topics[0].title).toContain('could not be checked');
    expect(topics[0].description).toContain('#9999');
    expect(topics[1].topicType).toBe('Error');
    expect(topics[1].title).toContain(MISSING_ACOUSTIC);
    expect(topics[1].title).not.toContain('#9999');
  });

  it('per-entity comments only proven violations on a mixed entity', () => {
    const topics = [...createBCFFromIDSReport(mixedSameEntityReport(), { topicGrouping: 'per-entity' }).topics.values()];
    expect(topics).toHaveLength(2);
    expect(topics[0].title).toContain('could not be checked');
    expect(topics[1].description).toContain('1 of 1 requirements failed');
    expect(topics[1].comments).toHaveLength(1);
    expect(topics[1].comments[0].comment).toContain(MISSING_ACOUSTIC);
    expect(topics[1].comments[0].comment).not.toContain('#9999');
  });

  it('per-specification omits unreadable requirements from comments and unreadable-only entities from viewpoints', () => {
    const sameTopics = [...createBCFFromIDSReport(mixedSameEntityReport(), { topicGrouping: 'per-specification' }).topics.values()];
    expect(sameTopics).toHaveLength(2);
    expect(sameTopics[1].comments).toHaveLength(1);
    expect(sameTopics[1].comments[0].comment).toContain(MISSING_ACOUSTIC);
    expect(sameTopics[1].comments[0].comment).not.toContain('#9999');

    const splitTopics = [...createBCFFromIDSReport(mixedSplitEntityReport(), { topicGrouping: 'per-specification' }).topics.values()];
    expect(splitTopics).toHaveLength(2);
    expect(splitTopics[1].description).toContain('1 of 3 entities failed');
    expect(splitTopics[1].comments).toHaveLength(1);
    expect(splitTopics[1].comments[0].comment).toContain('Broken Wall');
    expect(splitTopics[1].comments[0].comment).not.toContain('Unreadable Wall');
    expect(splitTopics[1].viewpoints[0].components?.selection?.map(c => c.ifcGuid)).toEqual(['3P3Gs$u5Y8Ag9OPfx4GM02']);
  });

  it('skips unreadable-only entities in per-entity and per-requirement even when includePassingEntities is true', () => {
    const perEntity = [...createBCFFromIDSReport(mixedSplitEntityReport(), { topicGrouping: 'per-entity' }).topics.values()];
    expect(perEntity.map(t => t.title)).toEqual([
      'Wall fire rating could not be checked',
      'IfcWall: Broken Wall',
    ]);

    const withPassing = [...createBCFFromIDSReport(mixedSplitEntityReport(), {
      topicGrouping: 'per-entity',
      includePassingEntities: true,
    }).topics.values()];
    expect(withPassing.map(t => t.title)).toEqual([
      'Wall fire rating could not be checked',
      'IfcWall: Broken Wall',
      'IfcWall: Clean Wall',
    ]);

    const perReq = [...createBCFFromIDSReport(mixedSplitEntityReport(), { topicGrouping: 'per-requirement' }).topics.values()];
    expect(perReq).toHaveLength(2);
    expect(perReq[1].title).toContain('Broken Wall');
  });

  it('filters file-wide (expressId: null) and multiple distinct gap entries on one entity from failure topics', () => {
    const report = mixedSameEntityReport();
    report.specificationResults[0].notEvaluated = [
      { expressId: null, reason: MISSING_UNITS },
      { expressId: 100, reason: UNREADABLE_FIRE },
      { expressId: 100, reason: UNREADABLE_LOAD },
    ];
    report.specificationResults[0].entityResults[0].requirementResults.push(
      {
        status: 'fail',
        facetType: 'property',
        checkedDescription: 'Pset_WallCommon.LoadBearing must exist',
        failureReason: UNREADABLE_LOAD,
      },
      {
        status: 'fail',
        facetType: 'property',
        checkedDescription: 'Qto_WallBaseQuantities.Length must be 5',
        failureReason: MISSING_UNITS,
      },
    );
    const topics = [...createBCFFromIDSReport(report, { topicGrouping: 'per-requirement' }).topics.values()];
    expect(topics).toHaveLength(2);
    expect(topics[1].title).toContain(MISSING_ACOUSTIC);
  });

  it.each(['per-entity', 'per-specification', 'per-requirement'] as const)(
    'does not suppress a missing-material failure when a broken property set is named "No material assigned" (%s)',
    topicGrouping => {
      const gapReason = 'No material assigned refers to missing member #994.';
      const report: IDSReportInput = {
        title: 'Prefix Collision',
        specificationResults: [{
          specification: { name: 'Wall material and properties' },
          status: 'fail',
          applicableCount: 1,
          passedCount: 0,
          failedCount: 1,
          notEvaluated: [{ expressId: 100, reason: gapReason }],
          entityResults: [{
            expressId: 100,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Wall A',
            globalId: '2O2Fr$t4X7Zf8NOew3FL01',
            passed: false,
            requirementResults: [
              {
                status: 'fail',
                facetType: 'property',
                checkedDescription: 'No material assigned.Code must exist',
                failureReason: gapReason,
              },
              {
                status: 'fail',
                facetType: 'material',
                checkedDescription: 'Material must be Concrete',
                failureReason: 'No material assigned',
              },
            ],
          }],
        }],
      };
      const topics = [...createBCFFromIDSReport(report, { topicGrouping }).topics.values()];
      expect(topics).toHaveLength(2);
      expect(topics[0].title).toContain('could not be checked');
      expect(topics[1].topicType).toBe('Error');
      const detail = `${topics[1].title}\n${topics[1].comments.map(c => c.comment).join('\n')}`;
      expect(detail).toContain('No material assigned');
      expect(detail).not.toContain('#994');
    },
  );

  it.each(['per-entity', 'per-requirement', 'per-specification'] as const)(
    'reports truthful cardinality diagnostics when the only failing entities were unreadable (%s)',
    topicGrouping => {
      const report: IDSReportInput = {
        title: 'Mixed Cardinality',
        specificationResults: [{
          specification: { name: 'At least five walls' },
          status: 'fail',
          applicableCount: 1,
          passedCount: 0,
          failedCount: 1,
          notEvaluated: [{ expressId: 100, reason: UNREADABLE_FIRE }],
          cardinalityResult: {
            passed: false,
            actualCount: 1,
            minExpected: 5,
            message: 'Expected at least 5, found 1',
          },
          entityResults: [{
            expressId: 100,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Unreadable Wall',
            globalId: '2O2Fr$t4X7Zf8NOew3FL01',
            passed: false,
            requirementResults: [{
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
              failureReason: UNREADABLE_FIRE,
            }],
          }],
        }],
      };
      const topics = [...createBCFFromIDSReport(report, { topicGrouping }).topics.values()];
      expect(topics).toHaveLength(2);
      expect(topics[0].title).toContain('could not be checked');
      expect(topics[1].description).toContain('Expected at least 5, found 1');
      expect(topics[1].description).not.toContain('0 applicable');
      if (topicGrouping !== 'per-specification') {
        expect(topics[1].title).toContain('cardinality requirement not met');
        expect(topics[1].description).toContain('(1 applicable entity matched).');
      } else {
        expect(topics[1].description).toContain('Cardinality: Expected at least 5, found 1');
      }
    },
  );

  it('keeps passing entity topics alongside cardinality and incomplete topics when includePassingEntities is true', () => {
    const report: IDSReportInput = {
      title: 'Cardinality With Passing Entity',
      specificationResults: [{
        specification: { name: 'At least five walls' },
        status: 'fail',
        applicableCount: 2,
        passedCount: 1,
        failedCount: 1,
        notEvaluated: [{ expressId: 100, reason: UNREADABLE_FIRE }],
        cardinalityResult: {
          passed: false,
          actualCount: 2,
          minExpected: 5,
          message: 'Expected at least 5, found 2',
        },
        entityResults: [
          {
            expressId: 100,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Unreadable Wall',
            globalId: '2O2Fr$t4X7Zf8NOew3FL01',
            passed: false,
            requirementResults: [{
              status: 'fail',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
              failureReason: UNREADABLE_FIRE,
            }],
          },
          {
            expressId: 300,
            modelId: 'model-1',
            entityType: 'IfcWall',
            entityName: 'Clean Wall',
            globalId: '1A1Br$s3W6Ye7MPex2EK03',
            passed: true,
            requirementResults: [{
              status: 'pass',
              facetType: 'property',
              checkedDescription: 'Pset_WallCommon.FireRating must exist',
            }],
          },
        ],
      }],
    };
    const withoutPassing = [...createBCFFromIDSReport(report, { topicGrouping: 'per-entity' }).topics.values()];
    expect(withoutPassing.map(t => t.title)).toEqual([
      'At least five walls could not be checked',
      'At least five walls: cardinality requirement not met',
    ]);
    expect(withoutPassing[1].description).toContain('(2 applicable entities matched).');

    const withPassing = [...createBCFFromIDSReport(report, {
      topicGrouping: 'per-entity',
      includePassingEntities: true,
    }).topics.values()];
    expect(withPassing.map(t => t.title)).toEqual([
      'At least five walls could not be checked',
      'At least five walls: cardinality requirement not met',
      'IfcWall: Clean Wall',
    ]);
  });

  it('labels omitted incomplete diagnostics past the 50-entry cap as diagnostics, not elements', () => {
    // 26 entities × 2 distinct reasons = 52 entries (2 omitted diagnostics from 1 entity).
    const gaps = Array.from({ length: 26 }, (_, i) => [
      { expressId: i + 1, reason: UNREADABLE_FIRE },
      { expressId: i + 1, reason: UNREADABLE_LOAD },
    ]).flat();
    const pluralReport = createMockReport();
    Object.assign(pluralReport.specificationResults[0], {
      error: 'Specification could not be checked.',
      notEvaluated: gaps,
    });
    const pluralTopic = [...createBCFFromIDSReport(pluralReport).topics.values()][0];
    expect(pluralTopic.description).toContain('… and 2 more diagnostics');
    expect(pluralTopic.description).not.toContain('more elements');

    const singularReport = createMockReport();
    Object.assign(singularReport.specificationResults[0], {
      error: 'Specification could not be checked.',
      notEvaluated: gaps.slice(0, 51),
    });
    const singularTopic = [...createBCFFromIDSReport(singularReport).topics.values()][0];
    expect(singularTopic.description).toContain('… and 1 more diagnostic');
    expect(singularTopic.description).not.toContain('more diagnostics');
  });
});
