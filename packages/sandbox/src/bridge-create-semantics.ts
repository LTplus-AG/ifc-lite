/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LLM semantic contracts and placement metadata for `bim.create` methods.
 */

import type { MethodSemanticContract } from './bridge-schema.js';

/**
 * Storey-relative constructors whose only LLM-relevant contract is their
 * coordinate frame — no required-key list, no forbidden keys, no custom shape
 * validation. They still need a `placement` tag for two reasons:
 *
 *  1. `buildPlacementSemanticsSection()` in the viewer system prompt lists the
 *     storey-relative methods by name. A method with no contract was simply
 *     absent from that list, so the model had no statement either way about
 *     which datum its coordinates are in.
 *  2. `validateStoreyElevationDoubling()` derives its coverage from this
 *     metadata. Anything missing here is a constructor the elevation-doubling
 *     preflight cannot see.
 *
 * `pointArity` here is inert for contract validation (rules are only built for
 * methods that declare `requiredKeys`/`anyOfKeys`/`forbiddenKeys`); it names
 * the coordinate keys the elevation check has to read.
 */
function storeyRelativeCoords(
  frame: 'position' | 'axis',
  entries: Record<string, string>,
): Partial<Record<string, MethodSemanticContract>> {
  const shape: Pick<MethodSemanticContract, 'pointArity' | 'axisPair'> = frame === 'position'
    ? { pointArity: { Position: 3 } }
    : { pointArity: { Start: 3, End: 3 }, axisPair: ['Start', 'End'] };

  return Object.fromEntries(
    Object.entries(entries).map(([name, useWhen]) => [name, {
      taskTags: ['create', 'repair'],
      placement: 'storey-relative',
      ...shape,
      useWhen,
    } satisfies MethodSemanticContract]),
  );
}

/** Semantic contracts keyed by `bim.create` method name. */
export const CREATE_METHOD_SEMANTICS: Partial<Record<string, MethodSemanticContract>> = {
  ...storeyRelativeCoords('position', {
    addIfcRamp: 'Create a ramp from its low-end base position, with width, length and optional rise.',
    addIfcFooting: 'Create a foundation footing whose Position is the top centre and whose Height extends downward.',
    addIfcPile: 'Create a deep-foundation pile whose Position is the top and whose Length extends downward.',
    addIfcSpace: 'Create a room volume on a storey.',
    addIfcFurnishingElement: 'Create a furniture or equipment bounding box.',
    addIfcBuildingElementProxy: 'Create a generic element for custom or unclassified objects.',
    addIfcCircularColumn: 'Create a column with a circular cross-section.',
    addIfcHollowCircularColumn: 'Create a column or pile with a hollow circular cross-section.',
  }),
  ...storeyRelativeCoords('axis', {
    addIfcIShapeBeam: 'Create a beam with an I-shape (wide-flange) cross-section along an axis.',
    addIfcLShapeMember: 'Create a member with an L-shape (angle) cross-section along an axis.',
    addIfcTShapeMember: 'Create a member with a T-shape cross-section along an axis.',
    addIfcUShapeMember: 'Create a member with a U-shape (channel) cross-section along an axis.',
    addIfcRectangleHollowBeam: 'Create a beam or column with a hollow rectangular (tube) cross-section along an axis.',
  }),
  project: {
    taskTags: ['create', 'repair'],
    useWhen: 'Start a new generated IFC model before creating storeys and elements.',
    cautions: ['Set Currency only when the source states one — there is no default, and an absent currency must stay absent.'],
  },
  toIfc: {
    taskTags: ['create', 'export'],
    useWhen: 'Finalize the in-memory IFC model and produce STEP content for preview or download.',
  },
  setColor: {
    taskTags: ['visualize', 'repair'],
    useWhen: 'Assign a named RGB color to a created element using [r, g, b] values between 0 and 1.',
  },
  addIfcBuildingStorey: {
    taskTags: ['create', 'repair'],
    requiredKeys: ['Elevation'],
    useWhen: 'Create a building storey container before adding level-based geometry.',
  },
  addIfcWall: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Start', 'End', 'Thickness', 'Height'],
    positiveKeys: ['Thickness', 'Height'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    useWhen: 'Create a wall from a start/end axis on the current storey.',
  },
  addIfcSlab: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Thickness'],
    anyOfKeys: [['Profile'], ['Width', 'Depth']],
    positiveKeys: ['Thickness', 'Width', 'Depth'],
    pointArity: { Position: 3 },
    customValidationId: 'slab-shape',
    useWhen: 'Create a slab from a rectangular footprint or a 2D point-array profile.',
  },
  addIfcColumn: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Depth', 'Height'],
    positiveKeys: ['Width', 'Depth', 'Height'],
    pointArity: { Position: 3 },
    useWhen: 'Create a vertical column from a base position and dimensions.',
  },
  addIfcBeam: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Start', 'End', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    useWhen: 'Create a beam from an axis on the current storey.',
  },
  addIfcMember: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Start', 'End', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    useWhen: 'Create mullions, braces, or facade members between two storey-relative points.',
    cautions: [
      'Inside storey loops, Start/End Z stay relative to the current storey — do NOT add its `Elevation`, the storey placement already applies it.',
    ],
  },
  addIfcPlate: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Depth', 'Thickness'],
    positiveKeys: ['Width', 'Depth', 'Thickness'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Height', message: '`bim.create.addIfcPlate(...)` uses `Depth` and `Thickness`, not `Height`.' },
      { key: 'Start', message: '`bim.create.addIfcPlate(...)` uses `Position`, not `Start`/`End`.' },
      { key: 'End', message: '`bim.create.addIfcPlate(...)` uses `Position`, not `Start`/`End`.' },
    ],
    useWhen: 'Create thin panels or facade plates from a storey-relative base point.',
    cautions: [
      'Facade plates repeated by storey use the same local `Position` Z on every storey — never `elevation + localOffset`, which places them at twice the height.',
    ],
  },
  addIfcCurtainWall: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Start', 'End', 'Height'],
    positiveKeys: ['Height', 'Thickness'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    useWhen: 'Create a curtain wall segment between two storey-relative points.',
    cautions: [
      'Inside storey loops, Start/End Z stay relative to the current storey — do NOT add its `Elevation`, the storey placement already applies it.',
    ],
  },
  addIfcRailing: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Start', 'End', 'Height'],
    positiveKeys: ['Height', 'Width'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    useWhen: 'Create a railing along a storey-relative axis.',
  },
  addIfcStair: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'NumberOfRisers', 'RiserHeight', 'TreadLength', 'Width'],
    positiveKeys: ['NumberOfRisers', 'RiserHeight', 'TreadLength', 'Width'],
    pointArity: { Position: 3 },
    useWhen: 'Create a stair from a base position and riser/tread definition.',
  },
  addIfcRoof: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Depth', 'Thickness'],
    positiveKeys: ['Width', 'Depth', 'Thickness', 'Slope'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Profile', message: '`bim.create.addIfcRoof(...)` does not support `Profile`. Use `Position`, `Width`, `Depth`, `Thickness`, and optional `Slope`.' },
      { key: 'ExtrusionHeight', message: '`bim.create.addIfcRoof(...)` uses `Depth`, not `ExtrusionHeight`.' },
      { key: 'Height', message: '`bim.create.addIfcRoof(...)` uses `Thickness` and `Depth`, not `Height`.' },
      { key: 'Overhang', message: '`bim.create.addIfcRoof(...)` does not support `Overhang`. Use `addIfcGableRoof(...)` for a house-style roof with pitch and overhang.' },
    ],
    customValidationId: 'roof-shape',
    useWhen: 'Create flat or mono-pitch roof slabs only.',
    cautions: [
      'Slope is in radians.',
      'Use addIfcGableRoof for house, pitched-roof, or gable-roof requests.',
    ],
  },
  addIfcGableRoof: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Depth', 'Thickness', 'Slope'],
    positiveKeys: ['Width', 'Depth', 'Thickness', 'Slope'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Profile', message: '`bim.create.addIfcGableRoof(...)` does not support `Profile`. Use `Position`, `Width`, `Depth`, `Thickness`, `Slope`, and optional `Overhang`.' },
      { key: 'ExtrusionHeight', message: '`bim.create.addIfcGableRoof(...)` uses `Thickness`, not `ExtrusionHeight`.' },
      { key: 'Height', message: '`bim.create.addIfcGableRoof(...)` uses `Thickness` for roof thickness and derives ridge height from `Slope`.' },
    ],
    customValidationId: 'roof-shape',
    useWhen: 'Create standard dual-pitch house roofs.',
    cautions: [
      'Slope is in radians.',
    ],
  },
  addIfcWallDoor: {
    taskTags: ['create', 'repair'],
    placement: 'wall-local',
    requiredKeys: ['Position', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height', 'Thickness'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Start', message: '`bim.create.addIfcWallDoor(...)` uses wall-local `Position`, not `Start`/`End`.' },
      { key: 'End', message: '`bim.create.addIfcWallDoor(...)` uses wall-local `Position`, not `Start`/`End`.' },
      { key: 'Rotation', message: '`bim.create.addIfcWallDoor(...)` auto-aligns to the host wall. Do not pass `Rotation`.' },
      { key: 'Direction', message: '`bim.create.addIfcWallDoor(...)` auto-aligns to the host wall. Do not pass `Direction`.' },
      { key: 'Axis', message: '`bim.create.addIfcWallDoor(...)` auto-aligns to the host wall. Do not pass `Axis`.' },
      { key: 'RefDirection', message: '`bim.create.addIfcWallDoor(...)` auto-aligns to the host wall. Do not pass `RefDirection`.' },
      { key: 'Placement', message: '`bim.create.addIfcWallDoor(...)` uses wall-local `Position`, not `Placement`.' },
    ],
    useWhen: 'Create a wall-hosted door aligned to a host wall.',
  },
  addIfcWallWindow: {
    taskTags: ['create', 'repair'],
    placement: 'wall-local',
    requiredKeys: ['Position', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height', 'Thickness'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Start', message: '`bim.create.addIfcWallWindow(...)` uses wall-local `Position`, not `Start`/`End`.' },
      { key: 'End', message: '`bim.create.addIfcWallWindow(...)` uses wall-local `Position`, not `Start`/`End`.' },
      { key: 'Rotation', message: '`bim.create.addIfcWallWindow(...)` auto-aligns to the host wall. Do not pass `Rotation`.' },
      { key: 'Direction', message: '`bim.create.addIfcWallWindow(...)` auto-aligns to the host wall. Do not pass `Direction`.' },
      { key: 'Axis', message: '`bim.create.addIfcWallWindow(...)` auto-aligns to the host wall. Do not pass `Axis`.' },
      { key: 'RefDirection', message: '`bim.create.addIfcWallWindow(...)` auto-aligns to the host wall. Do not pass `RefDirection`.' },
      { key: 'Placement', message: '`bim.create.addIfcWallWindow(...)` uses wall-local `Position`, not `Placement`.' },
    ],
    useWhen: 'Create a wall-hosted window aligned to a host wall.',
  },
  addIfcDoor: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height', 'Thickness'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Start', message: '`bim.create.addIfcDoor(...)` uses `Position`, not `Start`/`End`.' },
      { key: 'End', message: '`bim.create.addIfcDoor(...)` uses `Position`, not `Start`/`End`.' },
      { key: 'Direction', message: '`bim.create.addIfcDoor(...)` does not support wall-axis rotation. It creates a standalone axis-aligned door element.' },
      { key: 'Rotation', message: '`bim.create.addIfcDoor(...)` does not support rotation. For wall-hosted inserts, use `bim.create.addIfcWallDoor(...)` or wall `Openings`.' },
      { key: 'Axis', message: '`bim.create.addIfcDoor(...)` does not accept `Axis`. It is not a generic placement API.' },
      { key: 'RefDirection', message: '`bim.create.addIfcDoor(...)` does not accept `RefDirection`. It is not auto-aligned to wall direction.' },
      { key: 'Placement', message: '`bim.create.addIfcDoor(...)` uses `Position`, not `Placement`.' },
    ],
    useWhen: 'Create a standalone axis-aligned door element (not hosted in a wall).',
    cautions: [
      'For wall-hosted inserts, use addIfcWallDoor or wall Openings instead.',
    ],
  },
  addIfcWindow: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['Position', 'Width', 'Height'],
    positiveKeys: ['Width', 'Height', 'Thickness'],
    pointArity: { Position: 3 },
    forbiddenKeys: [
      { key: 'Start', message: '`bim.create.addIfcWindow(...)` uses `Position`, not `Start`/`End`.' },
      { key: 'End', message: '`bim.create.addIfcWindow(...)` uses `Position`, not `Start`/`End`.' },
      { key: 'Direction', message: '`bim.create.addIfcWindow(...)` does not support wall-axis rotation. It creates a standalone axis-aligned window element.' },
      { key: 'Rotation', message: '`bim.create.addIfcWindow(...)` does not support rotation. For wall-hosted inserts, use `bim.create.addIfcWallWindow(...)` or wall `Openings`.' },
      { key: 'Axis', message: '`bim.create.addIfcWindow(...)` does not accept `Axis`. It is not a generic placement API.' },
      { key: 'RefDirection', message: '`bim.create.addIfcWindow(...)` does not accept `RefDirection`. It is not auto-aligned to wall direction.' },
      { key: 'Placement', message: '`bim.create.addIfcWindow(...)` uses `Position`, not `Placement`.' },
    ],
    useWhen: 'Create a standalone axis-aligned window element (not hosted in a wall).',
    cautions: [
      'For wall-hosted inserts, use addIfcWallWindow or wall Openings instead.',
    ],
  },
  addElement: {
    taskTags: ['create', 'repair'],
    placement: 'explicit-placement',
    requiredKeys: ['IfcType', 'Placement', 'Profile', 'Depth'],
    positiveKeys: ['Depth'],
    customValidationId: 'generic-element',
    useWhen: 'Create advanced IFC entities only when no dedicated helper exists.',
    cautions: [
      '`Placement` is resolved against the storey you passed, not the world — `Location` Z is storey-relative and must not include the storey `Elevation`.',
    ],
  },
  addAxisElement: {
    taskTags: ['create', 'repair'],
    placement: 'storey-relative',
    requiredKeys: ['IfcType', 'Start', 'End', 'Profile'],
    pointArity: { Start: 3, End: 3 },
    axisPair: ['Start', 'End'],
    customValidationId: 'axis-element',
    useWhen: 'Create advanced axis-based IFC entities when no dedicated helper exists.',
  },
};
