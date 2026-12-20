/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ISO 128-50 / BS 1192 standard architectural hatch pattern presets for 2D drawings.
 */

export type HatchPatternType =
  | 'solid'
  | 'diagonal'
  | 'cross-hatch'
  | 'horizontal'
  | 'vertical'
  | 'brick'
  | 'concrete'
  | 'insulation'
  | 'earth'
  | 'wood'
  | 'steel'
  | 'glass'
  | 'none';

export interface HatchPattern {
  /** Pattern type */
  type: HatchPatternType;
  /** Line spacing in millimetres on the printed sheet (paper mm), at every drawing scale */
  spacing: number;
  /** Primary angle in degrees */
  angle: number;
  /** Line weight in mm */
  lineWeight: number;
  /** Line color (hex) */
  strokeColor: string;
  /** Fill color for solid fills (hex with alpha) */
  fillColor?: string;
  /** Secondary angle for cross-hatch patterns */
  secondaryAngle?: number;
}

/**
 * ISO 128-50 / BS 1192 standard architectural hatch patterns
 * Maps IFC types to appropriate patterns
 */
export const HATCH_PATTERNS: Record<string, HatchPattern> = {
  // ─────────────────────────────────────────────────────────────────────────
  // WALLS
  // ─────────────────────────────────────────────────────────────────────────
  IfcWall: {
    type: 'diagonal',
    spacing: 3.0,
    angle: 45,
    lineWeight: 0.18,
    strokeColor: '#000000',
  },
  IfcWallStandardCase: {
    type: 'diagonal',
    spacing: 3.0,
    angle: 45,
    lineWeight: 0.18,
    strokeColor: '#000000',
  },
  IfcCurtainWall: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#0066CC',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // SLABS & FLOORS
  // ─────────────────────────────────────────────────────────────────────────
  IfcSlab: {
    type: 'concrete',
    spacing: 2.5,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#666666',
  },
  IfcRoof: {
    type: 'cross-hatch',
    spacing: 4.0,
    angle: 45,
    secondaryAngle: -45,
    lineWeight: 0.13,
    strokeColor: '#8B4513',
  },
  IfcCovering: {
    type: 'horizontal',
    spacing: 8.0,
    angle: 0,
    lineWeight: 0.09,
    strokeColor: '#999999',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // STRUCTURAL
  // ─────────────────────────────────────────────────────────────────────────
  IfcColumn: {
    type: 'steel',
    spacing: 2.0,
    angle: 45,
    lineWeight: 0.25,
    strokeColor: '#333333',
  },
  IfcBeam: {
    type: 'steel',
    spacing: 2.0,
    angle: 45,
    lineWeight: 0.25,
    strokeColor: '#333333',
  },
  IfcMember: {
    type: 'diagonal',
    spacing: 2.5,
    angle: 45,
    lineWeight: 0.18,
    strokeColor: '#444444',
  },
  IfcPlate: {
    type: 'steel',
    spacing: 1.5,
    angle: 45,
    lineWeight: 0.18,
    strokeColor: '#555555',
  },
  IfcFooting: {
    type: 'concrete',
    spacing: 3.0,
    angle: 0,
    lineWeight: 0.18,
    strokeColor: '#777777',
  },
  IfcPile: {
    type: 'concrete',
    spacing: 2.5,
    angle: 0,
    lineWeight: 0.18,
    strokeColor: '#666666',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // OPENINGS
  // ─────────────────────────────────────────────────────────────────────────
  IfcWindow: {
    type: 'glass',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#0099CC',
    fillColor: 'rgba(200, 230, 255, 0.3)',
  },
  IfcDoor: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.25,
    strokeColor: '#000000',
  },
  IfcOpeningElement: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#CCCCCC',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // STAIRS & CIRCULATION
  // ─────────────────────────────────────────────────────────────────────────
  IfcStair: {
    type: 'horizontal',
    spacing: 5.0,
    angle: 0,
    lineWeight: 0.18,
    strokeColor: '#444444',
  },
  IfcStairFlight: {
    type: 'horizontal',
    spacing: 5.0,
    angle: 0,
    lineWeight: 0.18,
    strokeColor: '#444444',
  },
  IfcRamp: {
    type: 'diagonal',
    spacing: 6.0,
    angle: 30,
    lineWeight: 0.13,
    strokeColor: '#555555',
  },
  IfcRailing: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#666666',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // MEP
  // ─────────────────────────────────────────────────────────────────────────
  IfcFlowTerminal: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#0066AA',
  },
  IfcFlowSegment: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.18,
    strokeColor: '#0066AA',
  },
  IfcDistributionElement: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#006688',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // SPACES & FURNISHING
  // ─────────────────────────────────────────────────────────────────────────
  IfcSpace: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.09,
    strokeColor: '#CCCCCC',
  },
  IfcFurnishingElement: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#888888',
  },
  IfcFurniture: {
    type: 'none',
    spacing: 0,
    angle: 0,
    lineWeight: 0.13,
    strokeColor: '#888888',
  },

  // ─────────────────────────────────────────────────────────────────────────
  // DEFAULT
  // ─────────────────────────────────────────────────────────────────────────
  default: {
    type: 'diagonal',
    spacing: 4.0,
    angle: 45,
    lineWeight: 0.13,
    strokeColor: '#666666',
  },
};

/**
 * Get hatch pattern for an IFC type
 */
export function getHatchPattern(ifcType: string): HatchPattern {
  return HATCH_PATTERNS[ifcType] || HATCH_PATTERNS['default'];
}
