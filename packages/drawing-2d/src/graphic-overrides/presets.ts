/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Built-in Graphic Override Presets
 *
 * Pre-configured override rule sets for common use cases.
 */

import type { GraphicOverridePreset, GraphicOverrideRule } from './types.js';
import { ifcTypeCriterion, propertyCriterion, andCriteria } from './rule-engine.js';
import { createDisciplinePresets } from './discipline-presets.js';

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

let ruleIdCounter = 0;
function generateRuleId(): string {
  return `builtin-rule-${++ruleIdCounter}`;
}

function createRule(
  name: string,
  criteria: GraphicOverrideRule['criteria'],
  style: GraphicOverrideRule['style'],
  priority: number = 100,
  description?: string
): GraphicOverrideRule {
  return {
    id: generateRuleId(),
    name,
    description,
    enabled: true,
    priority,
    criteria,
    style,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// ARCHITECTURAL STANDARDS PRESET
// ═══════════════════════════════════════════════════════════════════════════

const ARCHITECTURAL_RULES: GraphicOverrideRule[] = [
  // Structural elements - heavy lines, concrete hatch
  createRule(
    'Walls - Heavy cut lines',
    ifcTypeCriterion(['IfcWall']),
    {
      lineWeight: 'heavy',
      strokeColor: '#000000',
      hatchPattern: 'diagonal',
      hatchSpacing: 3,
      hatchAngle: 45,
    },
    100,
    'Standard wall representation'
  ),
  createRule(
    'Columns - Heavy cut lines',
    ifcTypeCriterion(['IfcColumn']),
    {
      lineWeight: 'heavy',
      strokeColor: '#000000',
      hatchPattern: 'cross-hatch',
      hatchSpacing: 2,
    },
    100
  ),
  createRule(
    'Slabs - Medium lines',
    ifcTypeCriterion(['IfcSlab']),
    {
      lineWeight: 'medium',
      fillColor: '#E0E0E0',
      hatchPattern: 'concrete',
    },
    90
  ),
  // Openings - lighter representation
  createRule(
    'Windows - Light blue tint',
    ifcTypeCriterion(['IfcWindow']),
    {
      lineWeight: 'light',
      fillColor: '#E3F2FD',
      strokeColor: '#1976D2',
      hatchPattern: 'none',
    },
    80
  ),
  createRule(
    'Doors - No fill',
    ifcTypeCriterion(['IfcDoor']),
    {
      lineWeight: 'medium',
      fillColor: '#FFFFFF',
      strokeColor: '#000000',
      hatchPattern: 'none',
    },
    80
  ),
  // Furniture - lightest
  createRule(
    'Furniture - Hairline',
    ifcTypeCriterion(['IfcFurnishingElement', 'IfcFurniture']),
    {
      lineWeight: 'hairline',
      strokeColor: '#666666',
      fillColor: '#F5F5F5',
      hatchPattern: 'none',
    },
    60
  ),
];

export const ARCHITECTURAL_PRESET: GraphicOverridePreset = {
  id: 'preset-architectural',
  name: 'Architectural Standards',
  description: 'ISO 128 compliant architectural drawing standards',
  icon: 'PenTool',
  rules: ARCHITECTURAL_RULES,
  builtIn: true,
  category: 'Standards',
};

// ═══════════════════════════════════════════════════════════════════════════
// FIRE SAFETY PRESET
// ═══════════════════════════════════════════════════════════════════════════

const FIRE_SAFETY_RULES: GraphicOverrideRule[] = [
  // Fire-rated walls (based on property)
  createRule(
    'Fire Rated 2hr+ - Red',
    andCriteria(
      ifcTypeCriterion(['IfcWall']),
      propertyCriterion('FireRating', 'greaterOrEqual', 120)
    ),
    {
      fillColor: '#FFCDD2',
      strokeColor: '#C62828',
      lineWeight: 'heavy',
      hatchPattern: 'diagonal',
      hatchColor: '#C62828',
    },
    200,
    '2-hour or higher fire rating'
  ),
  createRule(
    'Fire Rated 1hr - Orange',
    andCriteria(
      ifcTypeCriterion(['IfcWall']),
      propertyCriterion('FireRating', 'greaterOrEqual', 60)
    ),
    {
      fillColor: '#FFE0B2',
      strokeColor: '#E65100',
      lineWeight: 'heavy',
      hatchPattern: 'diagonal',
      hatchColor: '#E65100',
    },
    190
  ),
  createRule(
    'Fire Rated 30min - Yellow',
    andCriteria(
      ifcTypeCriterion(['IfcWall']),
      propertyCriterion('FireRating', 'greaterOrEqual', 30)
    ),
    {
      fillColor: '#FFF9C4',
      strokeColor: '#F9A825',
      lineWeight: 'medium',
      hatchPattern: 'diagonal',
      hatchColor: '#F9A825',
    },
    180
  ),
  // Fire doors
  createRule(
    'Fire Doors - Red outline',
    andCriteria(
      ifcTypeCriterion(['IfcDoor']),
      propertyCriterion('FireRating', 'exists')
    ),
    {
      strokeColor: '#C62828',
      lineWeight: 'heavy',
    },
    200
  ),
  // Escape routes (spaces marked as circulation)
  createRule(
    'Escape Routes - Green',
    andCriteria(
      ifcTypeCriterion(['IfcSpace']),
      propertyCriterion('OccupancyType', 'contains', 'CIRCULATION')
    ),
    {
      fillColor: '#C8E6C9',
      strokeColor: '#2E7D32',
      lineWeight: 'light',
    },
    150
  ),
];

export const FIRE_SAFETY_PRESET: GraphicOverridePreset = {
  id: 'preset-fire-safety',
  name: 'Fire Safety',
  description: 'Highlight fire-rated elements and escape routes',
  icon: 'Flame',
  rules: FIRE_SAFETY_RULES,
  builtIn: true,
  category: 'Safety',
};

const {
  structuralPreset: STRUCTURAL_PRESET,
  mepPreset: MEP_PRESET,
} = createDisciplinePresets(createRule);

export { STRUCTURAL_PRESET, MEP_PRESET };

// ═══════════════════════════════════════════════════════════════════════════
// IFC MATERIALS PRESET (default - uses actual colors from IFC file)
// ═══════════════════════════════════════════════════════════════════════════

export const VIEW_3D_PRESET: GraphicOverridePreset = {
  id: 'preset-3d-colors',
  name: 'Default',
  description: 'By material color',
  icon: 'Palette',
  rules: [], // No rules needed - colors come from mesh data directly
  builtIn: true,
  category: 'Standards',
};

// ═══════════════════════════════════════════════════════════════════════════
// MONOCHROME PRESET
// ═══════════════════════════════════════════════════════════════════════════

const MONOCHROME_RULES: GraphicOverrideRule[] = [
  createRule(
    'All elements - Black and white',
    { type: 'all' },
    {
      strokeColor: '#000000',
      fillColor: '#FFFFFF',
      hatchColor: '#000000',
    },
    1
  ),
  createRule(
    'Cut elements - Gray fill',
    ifcTypeCriterion(['IfcWall', 'IfcColumn', 'IfcSlab', 'IfcBeam']),
    {
      fillColor: '#E0E0E0',
    },
    10
  ),
];

export const MONOCHROME_PRESET: GraphicOverridePreset = {
  id: 'preset-monochrome',
  name: 'Monochrome',
  description: 'Black and white print-ready output',
  icon: 'Printer',
  rules: MONOCHROME_RULES,
  builtIn: true,
  category: 'Output',
};

// ═══════════════════════════════════════════════════════════════════════════
// ALL BUILT-IN PRESETS
// ═══════════════════════════════════════════════════════════════════════════

export const BUILT_IN_PRESETS: GraphicOverridePreset[] = [
  VIEW_3D_PRESET,
  ARCHITECTURAL_PRESET,
  FIRE_SAFETY_PRESET,
  STRUCTURAL_PRESET,
  MEP_PRESET,
  MONOCHROME_PRESET,
];

/**
 * Get a built-in preset by ID
 */
export function getBuiltInPreset(id: string): GraphicOverridePreset | undefined {
  return BUILT_IN_PRESETS.find((p) => p.id === id);
}

/**
 * Get all built-in presets for a category
 */
export function getPresetsByCategory(category: string): GraphicOverridePreset[] {
  return BUILT_IN_PRESETS.filter((p) => p.category === category);
}
