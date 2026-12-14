/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Discipline-Specific Graphic Override Presets
 *
 * Structural and MEP preset builders shared by built-in graphic override presets.
 */

import type { GraphicOverridePreset, GraphicOverrideRule } from './types.js';
import { ifcTypeCriterion, propertyCriterion, andCriteria } from './rule-engine.js';

/** Factory signature matching `createRule` so rule IDs keep sequence order. */
export type PresetRuleFactory = (
  name: string,
  criteria: GraphicOverrideRule['criteria'],
  style: GraphicOverrideRule['style'],
  priority?: number,
  description?: string
) => GraphicOverrideRule;

/**
 * Build the structural and MEP discipline graphic override presets using the
 * caller's rule factory in exact sequence order.
 */
export function createDisciplinePresets(createRule: PresetRuleFactory): {
  structuralPreset: GraphicOverridePreset;
  mepPreset: GraphicOverridePreset;
} {
  // ═════════════════════════════════════════════════════════════════════════
  // STRUCTURAL PRESET
  // ═════════════════════════════════════════════════════════════════════════

  const structuralRules: GraphicOverrideRule[] = [
    // Highlight all structural elements
    createRule(
      'Load-bearing Walls - Blue',
      andCriteria(
        ifcTypeCriterion(['IfcWall']),
        propertyCriterion('LoadBearing', 'equals', true)
      ),
      {
        fillColor: '#BBDEFB',
        strokeColor: '#1565C0',
        lineWeight: 'heavy',
        hatchPattern: 'diagonal',
        hatchColor: '#1565C0',
      },
      200
    ),
    createRule(
      'Columns - Blue heavy',
      ifcTypeCriterion(['IfcColumn']),
      {
        fillColor: '#90CAF9',
        strokeColor: '#0D47A1',
        lineWeight: 'heavy',
        hatchPattern: 'cross-hatch',
        hatchColor: '#0D47A1',
      },
      190
    ),
    createRule(
      'Beams - Blue medium',
      ifcTypeCriterion(['IfcBeam']),
      {
        fillColor: '#64B5F6',
        strokeColor: '#1976D2',
        lineWeight: 'medium',
        hatchPattern: 'diagonal',
      },
      180
    ),
    createRule(
      'Slabs - Light blue',
      ifcTypeCriterion(['IfcSlab']),
      {
        fillColor: '#E3F2FD',
        strokeColor: '#42A5F5',
        lineWeight: 'medium',
      },
      170
    ),
    createRule(
      'Footings - Dark blue',
      ifcTypeCriterion(['IfcFooting', 'IfcPile']),
      {
        fillColor: '#1976D2',
        strokeColor: '#0D47A1',
        lineWeight: 'heavy',
        hatchPattern: 'concrete',
      },
      200
    ),
    // Fade non-structural
    createRule(
      'Non-structural - Faded',
      ifcTypeCriterion(['IfcFurnishingElement', 'IfcFurniture', 'IfcCovering']),
      {
        opacity: 0.3,
        lineWeight: 'hairline',
      },
      50
    ),
  ];

  const structuralPreset: GraphicOverridePreset = {
    id: 'preset-structural',
    name: 'Structural Highlight',
    description: 'Emphasize structural elements, fade non-structural',
    icon: 'Building2',
    rules: structuralRules,
    builtIn: true,
    category: 'Discipline',
  };

  // ═════════════════════════════════════════════════════════════════════════
  // MEP (MECHANICAL, ELECTRICAL, PLUMBING) PRESET
  // ═════════════════════════════════════════════════════════════════════════

  const mepRules: GraphicOverrideRule[] = [
    // HVAC - Blue
    createRule(
      'HVAC Ducts - Blue',
      ifcTypeCriterion(['IfcDuctSegment', 'IfcDuctFitting']),
      {
        fillColor: '#E3F2FD',
        strokeColor: '#1976D2',
        lineWeight: 'medium',
      },
      150
    ),
    createRule(
      'Air Terminals - Blue',
      ifcTypeCriterion(['IfcAirTerminal', 'IfcAirTerminalBox']),
      {
        fillColor: '#BBDEFB',
        strokeColor: '#1565C0',
        lineWeight: 'light',
      },
      140
    ),
    // Plumbing - Green
    createRule(
      'Pipes - Green',
      ifcTypeCriterion(['IfcPipeSegment', 'IfcPipeFitting']),
      {
        fillColor: '#E8F5E9',
        strokeColor: '#388E3C',
        lineWeight: 'medium',
      },
      150
    ),
    createRule(
      'Plumbing Fixtures - Green',
      ifcTypeCriterion(['IfcSanitaryTerminal', 'IfcWasteTerminal']),
      {
        fillColor: '#C8E6C9',
        strokeColor: '#2E7D32',
        lineWeight: 'light',
      },
      140
    ),
    // Electrical - Yellow/Orange
    createRule(
      'Cable Trays - Orange',
      ifcTypeCriterion(['IfcCableCarrierSegment', 'IfcCableCarrierFitting']),
      {
        fillColor: '#FFF3E0',
        strokeColor: '#E65100',
        lineWeight: 'light',
      },
      150
    ),
    createRule(
      'Electrical Equipment - Yellow',
      ifcTypeCriterion(['IfcElectricDistributionBoard', 'IfcSwitchingDevice', 'IfcOutlet']),
      {
        fillColor: '#FFFDE7',
        strokeColor: '#F9A825',
        lineWeight: 'light',
      },
      140
    ),
    // Fade architectural
    createRule(
      'Architectural - Faded',
      ifcTypeCriterion(['IfcWall', 'IfcSlab', 'IfcDoor', 'IfcWindow']),
      {
        opacity: 0.4,
        strokeColor: '#9E9E9E',
      },
      50
    ),
  ];

  const mepPreset: GraphicOverridePreset = {
    id: 'preset-mep',
    name: 'MEP Highlight',
    description: 'Color-code mechanical, electrical, and plumbing systems',
    icon: 'Wrench',
    rules: mepRules,
    builtIn: true,
    category: 'Discipline',
  };

  return { structuralPreset, mepPreset };
}
