/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the shapes of the types split out of `types.ts` into
 * `projection-types.ts` and `architectural-types.ts`, as re-exported by
 * `types.ts`. A renamed, dropped, added or retyped field fails the test
 * typecheck.
 */

import { describe, expectTypeOf, it } from 'vitest';
import type { DrawingLine } from './drawing-line-types.js';
import type { DoorOperationType, WindowPartitioningType } from './openings/operation-types.js';
// Reached through `./types.js` (which main already has), so the revert oracle
// exercises the shape pins instead of failing on a missing module.
import type * as Types from './types.js';
import type { Drawing2D, Point2D, Vec3 } from './types.js';

describe('projection-types shapes (#13375)', () => {
  it('pins EdgeData, MeshOutline2D and ProfileEntry exactly', () => {
    expectTypeOf<Types.EdgeData>().toEqualTypeOf<{
      v0: Vec3; v1: Vec3; face0Normal: Vec3 | null; face1Normal: Vec3 | null; dihedralAngle: number;
      type: 'crease' | 'boundary' | 'smooth'; entityId: number; ifcType: string; modelIndex: number;
    }>();
    expectTypeOf<Types.MeshOutline2D>().toEqualTypeOf<{
      contours: ReadonlyArray<ArrayLike<number>>; axisMin: number; axisMax: number;
    }>();
    expectTypeOf<Types.ProfileEntry>().toEqualTypeOf<{
      expressId: number; ifcType: string; outerPoints: Float32Array; holeCounts: Uint32Array; holePoints: Float32Array;
      transform: Float32Array; extrusionDir: Float32Array; extrusionDepth: number; modelIndex: number;
    }>();
  });
});

describe('architectural-types shapes (#13375)', () => {
  it('pins opening and relationship types', () => {
    expectTypeOf<Types.OpeningInfo>().toEqualTypeOf<{
      type: 'door' | 'window' | 'opening'; openingId: number; hostElementId: number; fillingElementId?: number;
      fillingType?: string; width: number; height: number; bounds3D: { min: Vec3; max: Vec3 };
      doorOperation?: DoorOperationType; windowPartitioning?: WindowPartitioningType; modelIndex: number;
    }>();
    expectTypeOf<Types.OpeningRelationships>().toEqualTypeOf<{
      voidedBy: Map<number, number[]>; filledBy: Map<number, number>; openingInfo: Map<number, Types.OpeningInfo>;
    }>();
    expectTypeOf<Types.VoidRelationship>().toEqualTypeOf<{ hostId: number; openingId: number }>();
    expectTypeOf<Types.FillRelationship>().toEqualTypeOf<{ openingId: number; elementId: number }>();
  });

  it('pins line weight and style types', () => {
    expectTypeOf<Types.LineWeight>().toEqualTypeOf<'heavy' | 'medium' | 'light' | 'hairline'>();
    expectTypeOf<Types.LineStyle>().toEqualTypeOf<'solid' | 'dashed' | 'dotted' | 'centerline' | 'phantom'>();
    expectTypeOf<Types.SemanticLineType>().toEqualTypeOf<
      'centerline' | 'wall-cut' | 'wall-projection' | 'column-cut' | 'slab-cut' | 'opening-frame' | 'door-swing'
      | 'door-leaf' | 'window-frame' | 'window-mullion' | 'stair-cut' | 'stair-nosing' | 'furniture' | 'equipment'
      | 'annotation' | 'dimension' | 'hidden'
    >();
    expectTypeOf<Types.LineWeightConfig>().toEqualTypeOf<{ weight: Types.LineWeight; widthMm: number; style: Types.LineStyle }>();
    // Extends DrawingLine: Omit pins its own fields; Pick (below) requires every base key and pins its type.
    expectTypeOf<Omit<Types.ArchitecturalLine, keyof DrawingLine>>().toEqualTypeOf<{
      lineWeight: Types.LineWeight; lineStyle: Types.LineStyle; semanticType: Types.SemanticLineType;
    }>();
    // Inherited fields keep the base's exact types (no narrowing override).
    expectTypeOf<Pick<Types.ArchitecturalLine, keyof DrawingLine>>().toEqualTypeOf<Pick<DrawingLine, keyof DrawingLine>>();
  });

  it('pins symbol types', () => {
    expectTypeOf<Types.SymbolType>().toEqualTypeOf<
      'door-swing' | 'window-frame' | 'door-sliding' | 'door-folding' | 'door-revolving' | 'stair-arrow'
      | 'north-arrow' | 'section-mark' | 'level-mark'
    >();
    expectTypeOf<Types.ArchitecturalSymbol>().toEqualTypeOf<{
      type: Types.SymbolType; position: Point2D; rotation: number; scale: number; parameters: Types.SymbolParameters;
      entityId?: number; modelIndex?: number;
    }>();
    expectTypeOf<Types.DoorSwingParameters>().toEqualTypeOf<{
      width: number; swingDirection: 1 | -1; swingAngle: number; hingePoint: Point2D; isDouble: boolean;
    }>();
    expectTypeOf<Types.SlidingDoorParameters>().toEqualTypeOf<{ width: number; slideDirection: 1 | -1; panelCount: number }>();
    expectTypeOf<Types.WindowFrameParameters>().toEqualTypeOf<{ width: number; frameDepth: number; mullionCount: number }>();
    expectTypeOf<Types.StairArrowParameters>().toEqualTypeOf<{ direction: 'up' | 'down'; length: number; riserCount?: number }>();
    expectTypeOf<Types.SymbolParameters>().toEqualTypeOf<
      Types.DoorSwingParameters | Types.SlidingDoorParameters | Types.WindowFrameParameters | Types.StairArrowParameters
      | Record<string, number | string | boolean>
    >();
  });

  it('pins layer and enhanced output types', () => {
    expectTypeOf<Types.AIALayerCode>().toEqualTypeOf<
      'A-WALL' | 'A-WALL-FULL' | 'A-WALL-PRHT' | 'A-DOOR' | 'A-GLAZ' | 'A-COLS' | 'A-FLOR' | 'A-CLNG' | 'A-ROOF'
      | 'A-STRS' | 'A-FURN' | 'A-EQPM' | 'A-PATT' | 'A-ANNO' | 'A-DIMS' | 'A-SYMB' | 'A-DETL' | 'A-ELEV' | 'A-SECT' | 'A-HIDN'
    >();
    expectTypeOf<Types.LayerDefinition>().toEqualTypeOf<{
      id: string; aiaCode: Types.AIALayerCode; label: string; visible: boolean; defaultWeight: Types.LineWeight; color: string;
    }>();
    expectTypeOf<Types.EntityMetadata>().toEqualTypeOf<{
      ifcType: string; bounds?: { min: Vec3; max: Vec3 }; properties?: Record<string, unknown>; typeOperationType?: string;
    }>();
    expectTypeOf<Types.DrawingContext>().toEqualTypeOf<{
      relationships?: { voids: Types.VoidRelationship[]; fills: Types.FillRelationship[] };
      entityMetadata?: Map<number, Types.EntityMetadata>;
    }>();
    // Extends Drawing2D: Omit pins its own fields; Pick (below) requires every base key and pins its type.
    expectTypeOf<Omit<Types.ArchitecturalDrawing2D, keyof Drawing2D>>().toEqualTypeOf<{
      symbols: Types.ArchitecturalSymbol[]; layers: Types.LayerDefinition[];
      architecturalLines: Types.ArchitecturalLine[]; openings: Types.OpeningInfo[];
    }>();
    // Inherited fields keep the base's exact types (no narrowing override).
    expectTypeOf<Pick<Types.ArchitecturalDrawing2D, keyof Drawing2D>>().toEqualTypeOf<Pick<Drawing2D, keyof Drawing2D>>();
  });
});
