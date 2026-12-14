/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pins the shapes of the types split out of `types.ts` into
 * `projection-types.ts` and `architectural-types.ts`, and that `types.ts`
 * re-exports the very same types. A renamed, dropped, added or retyped field
 * fails the test typecheck.
 */

import { describe, expectTypeOf, it } from 'vitest';
import type * as Projection from './projection-types.js';
import type * as Arch from './architectural-types.js';
import type * as Types from './types.js';
import type { DrawingLine } from './drawing-line-types.js';
import type { DoorOperationType, WindowPartitioningType } from './openings/operation-types.js';
import type { Drawing2D, Point2D, Vec3 } from './types.js';

describe('projection-types shapes (#13375)', () => {
  it('pins EdgeData, MeshOutline2D and ProfileEntry exactly', () => {
    expectTypeOf<Projection.EdgeData>().toEqualTypeOf<{
      v0: Vec3; v1: Vec3; face0Normal: Vec3 | null; face1Normal: Vec3 | null; dihedralAngle: number;
      type: 'crease' | 'boundary' | 'smooth'; entityId: number; ifcType: string; modelIndex: number;
    }>();
    expectTypeOf<Projection.MeshOutline2D>().toEqualTypeOf<{
      contours: ReadonlyArray<ArrayLike<number>>; axisMin: number; axisMax: number;
    }>();
    expectTypeOf<Projection.ProfileEntry>().toEqualTypeOf<{
      expressId: number; ifcType: string; outerPoints: Float32Array; holeCounts: Uint32Array; holePoints: Float32Array;
      transform: Float32Array; extrusionDir: Float32Array; extrusionDepth: number; modelIndex: number;
    }>();
  });
});

describe('architectural-types shapes (#13375)', () => {
  it('pins opening and relationship types', () => {
    expectTypeOf<Arch.OpeningInfo>().toEqualTypeOf<{
      type: 'door' | 'window' | 'opening'; openingId: number; hostElementId: number; fillingElementId?: number;
      fillingType?: string; width: number; height: number; bounds3D: { min: Vec3; max: Vec3 };
      doorOperation?: DoorOperationType; windowPartitioning?: WindowPartitioningType; modelIndex: number;
    }>();
    expectTypeOf<Arch.OpeningRelationships>().toEqualTypeOf<{
      voidedBy: Map<number, number[]>; filledBy: Map<number, number>; openingInfo: Map<number, Arch.OpeningInfo>;
    }>();
    expectTypeOf<Arch.VoidRelationship>().toEqualTypeOf<{ hostId: number; openingId: number }>();
    expectTypeOf<Arch.FillRelationship>().toEqualTypeOf<{ openingId: number; elementId: number }>();
  });

  it('pins line weight and style types', () => {
    expectTypeOf<Arch.LineWeight>().toEqualTypeOf<'heavy' | 'medium' | 'light' | 'hairline'>();
    expectTypeOf<Arch.LineStyle>().toEqualTypeOf<'solid' | 'dashed' | 'dotted' | 'centerline' | 'phantom'>();
    expectTypeOf<Arch.SemanticLineType>().toEqualTypeOf<
      'centerline' | 'wall-cut' | 'wall-projection' | 'column-cut' | 'slab-cut' | 'opening-frame' | 'door-swing'
      | 'door-leaf' | 'window-frame' | 'window-mullion' | 'stair-cut' | 'stair-nosing' | 'furniture' | 'equipment'
      | 'annotation' | 'dimension' | 'hidden'
    >();
    expectTypeOf<Arch.LineWeightConfig>().toEqualTypeOf<{ weight: Arch.LineWeight; widthMm: number; style: Arch.LineStyle }>();
    // Extends DrawingLine: pin its own fields, its exact key set and the base relation.
    expectTypeOf<Omit<Arch.ArchitecturalLine, keyof DrawingLine>>().toEqualTypeOf<{
      lineWeight: Arch.LineWeight; lineStyle: Arch.LineStyle; semanticType: Arch.SemanticLineType;
    }>();
    expectTypeOf<keyof Arch.ArchitecturalLine>().toEqualTypeOf<keyof DrawingLine | 'lineWeight' | 'lineStyle' | 'semanticType'>();
    expectTypeOf<Arch.ArchitecturalLine>().toExtend<DrawingLine>();
    // Inherited fields keep the base's exact types (no narrowing override).
    expectTypeOf<Pick<Arch.ArchitecturalLine, keyof DrawingLine>>().toEqualTypeOf<Pick<DrawingLine, keyof DrawingLine>>();
  });

  it('pins symbol types', () => {
    expectTypeOf<Arch.SymbolType>().toEqualTypeOf<
      'door-swing' | 'window-frame' | 'door-sliding' | 'door-folding' | 'door-revolving' | 'stair-arrow'
      | 'north-arrow' | 'section-mark' | 'level-mark'
    >();
    expectTypeOf<Arch.ArchitecturalSymbol>().toEqualTypeOf<{
      type: Arch.SymbolType; position: Point2D; rotation: number; scale: number; parameters: Arch.SymbolParameters;
      entityId?: number; modelIndex?: number;
    }>();
    expectTypeOf<Arch.DoorSwingParameters>().toEqualTypeOf<{
      width: number; swingDirection: 1 | -1; swingAngle: number; hingePoint: Point2D; isDouble: boolean;
    }>();
    expectTypeOf<Arch.SlidingDoorParameters>().toEqualTypeOf<{ width: number; slideDirection: 1 | -1; panelCount: number }>();
    expectTypeOf<Arch.WindowFrameParameters>().toEqualTypeOf<{ width: number; frameDepth: number; mullionCount: number }>();
    expectTypeOf<Arch.StairArrowParameters>().toEqualTypeOf<{ direction: 'up' | 'down'; length: number; riserCount?: number }>();
    expectTypeOf<Arch.SymbolParameters>().toEqualTypeOf<
      Arch.DoorSwingParameters | Arch.SlidingDoorParameters | Arch.WindowFrameParameters | Arch.StairArrowParameters
      | Record<string, number | string | boolean>
    >();
  });

  it('pins layer and enhanced output types', () => {
    expectTypeOf<Arch.AIALayerCode>().toEqualTypeOf<
      'A-WALL' | 'A-WALL-FULL' | 'A-WALL-PRHT' | 'A-DOOR' | 'A-GLAZ' | 'A-COLS' | 'A-FLOR' | 'A-CLNG' | 'A-ROOF'
      | 'A-STRS' | 'A-FURN' | 'A-EQPM' | 'A-PATT' | 'A-ANNO' | 'A-DIMS' | 'A-SYMB' | 'A-DETL' | 'A-ELEV' | 'A-SECT' | 'A-HIDN'
    >();
    expectTypeOf<Arch.LayerDefinition>().toEqualTypeOf<{
      id: string; aiaCode: Arch.AIALayerCode; label: string; visible: boolean; defaultWeight: Arch.LineWeight; color: string;
    }>();
    expectTypeOf<Arch.EntityMetadata>().toEqualTypeOf<{
      ifcType: string; bounds?: { min: Vec3; max: Vec3 }; properties?: Record<string, unknown>; typeOperationType?: string;
    }>();
    expectTypeOf<Arch.DrawingContext>().toEqualTypeOf<{
      relationships?: { voids: Arch.VoidRelationship[]; fills: Arch.FillRelationship[] };
      entityMetadata?: Map<number, Arch.EntityMetadata>;
    }>();
    // Extends Drawing2D: pin its own fields, its exact key set and the base relation.
    expectTypeOf<Omit<Arch.ArchitecturalDrawing2D, keyof Drawing2D>>().toEqualTypeOf<{
      symbols: Arch.ArchitecturalSymbol[]; layers: Arch.LayerDefinition[];
      architecturalLines: Arch.ArchitecturalLine[]; openings: Arch.OpeningInfo[];
    }>();
    expectTypeOf<keyof Arch.ArchitecturalDrawing2D>()
      .toEqualTypeOf<keyof Drawing2D | 'symbols' | 'layers' | 'architecturalLines' | 'openings'>();
    expectTypeOf<Arch.ArchitecturalDrawing2D>().toExtend<Drawing2D>();
    // Inherited fields keep the base's exact types (no narrowing override).
    expectTypeOf<Pick<Arch.ArchitecturalDrawing2D, keyof Drawing2D>>().toEqualTypeOf<Pick<Drawing2D, keyof Drawing2D>>();
  });
});

describe('types.ts re-exports the moved types unchanged (#13375)', () => {
  it('resolves each name to the same type through ./types.js', () => {
    expectTypeOf<Types.EdgeData>().toEqualTypeOf<Projection.EdgeData>();
    expectTypeOf<Types.MeshOutline2D>().toEqualTypeOf<Projection.MeshOutline2D>();
    expectTypeOf<Types.ProfileEntry>().toEqualTypeOf<Projection.ProfileEntry>();
    expectTypeOf<Types.OpeningInfo>().toEqualTypeOf<Arch.OpeningInfo>();
    expectTypeOf<Types.OpeningRelationships>().toEqualTypeOf<Arch.OpeningRelationships>();
    expectTypeOf<Types.VoidRelationship>().toEqualTypeOf<Arch.VoidRelationship>();
    expectTypeOf<Types.FillRelationship>().toEqualTypeOf<Arch.FillRelationship>();
    expectTypeOf<Types.LineWeight>().toEqualTypeOf<Arch.LineWeight>();
    expectTypeOf<Types.LineStyle>().toEqualTypeOf<Arch.LineStyle>();
    expectTypeOf<Types.SemanticLineType>().toEqualTypeOf<Arch.SemanticLineType>();
    expectTypeOf<Types.LineWeightConfig>().toEqualTypeOf<Arch.LineWeightConfig>();
    expectTypeOf<Types.ArchitecturalLine>().toEqualTypeOf<Arch.ArchitecturalLine>();
    expectTypeOf<Types.SymbolType>().toEqualTypeOf<Arch.SymbolType>();
    expectTypeOf<Types.ArchitecturalSymbol>().toEqualTypeOf<Arch.ArchitecturalSymbol>();
    expectTypeOf<Types.DoorSwingParameters>().toEqualTypeOf<Arch.DoorSwingParameters>();
    expectTypeOf<Types.SlidingDoorParameters>().toEqualTypeOf<Arch.SlidingDoorParameters>();
    expectTypeOf<Types.WindowFrameParameters>().toEqualTypeOf<Arch.WindowFrameParameters>();
    expectTypeOf<Types.StairArrowParameters>().toEqualTypeOf<Arch.StairArrowParameters>();
    expectTypeOf<Types.SymbolParameters>().toEqualTypeOf<Arch.SymbolParameters>();
    expectTypeOf<Types.AIALayerCode>().toEqualTypeOf<Arch.AIALayerCode>();
    expectTypeOf<Types.LayerDefinition>().toEqualTypeOf<Arch.LayerDefinition>();
    expectTypeOf<Types.DrawingContext>().toEqualTypeOf<Arch.DrawingContext>();
    expectTypeOf<Types.EntityMetadata>().toEqualTypeOf<Arch.EntityMetadata>();
    expectTypeOf<Types.ArchitecturalDrawing2D>().toEqualTypeOf<Arch.ArchitecturalDrawing2D>();
    expectTypeOf<Types.DoorOperationType>().toEqualTypeOf<DoorOperationType>();
    expectTypeOf<Types.WindowPartitioningType>().toEqualTypeOf<WindowPartitioningType>();
  });
});
