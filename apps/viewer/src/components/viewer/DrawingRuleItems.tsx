/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Preset and custom rule item subcomponents extracted from
 * `DrawingSettingsPanel.tsx`.
 */

import { useCallback, useMemo } from 'react';
import { Trash2, GripVertical, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import type { GraphicOverrideRule, GraphicStyle } from '@ifc-lite/drawing-2d';

// Common IFC types for the dropdown
const COMMON_IFC_TYPES = [
  'IfcWall',
  'IfcWallStandardCase',
  'IfcSlab',
  'IfcColumn',
  'IfcBeam',
  'IfcDoor',
  'IfcWindow',
  'IfcStair',
  'IfcRoof',
  'IfcRailing',
  'IfcCovering',
  'IfcFurnishingElement',
  'IfcSpace',
  'IfcBuildingElementProxy',
];

// Line weight presets
const LINE_WEIGHTS = [
  { value: 'heavy', label: 'Heavy (0.5mm)' },
  { value: 'medium', label: 'Medium (0.35mm)' },
  { value: 'light', label: 'Light (0.25mm)' },
  { value: 'hairline', label: 'Hairline (0.18mm)' },
];

/** Format the IFC class summary label shown for a read-only preset rule. */
export function formatPresetRuleTypes(criteria: GraphicOverrideRule['criteria']): string {
  if ('ifcTypes' in criteria && criteria.ifcTypes) {
    return criteria.ifcTypes.join(', ');
  }
  if ('conditions' in criteria) {
    // Find ifcType criteria in conditions
    for (const condition of criteria.conditions) {
      if ('ifcTypes' in condition && condition.ifcTypes) {
        return condition.ifcTypes.join(', ');
      }
    }
  }
  return 'All';
}

// Read-only preset rule display
export function PresetRuleItem({ rule }: { rule: GraphicOverrideRule }) {
  // Extract IFC types from criteria
  const ifcTypes = useMemo(() => formatPresetRuleTypes(rule.criteria), [rule.criteria]);

  return (
    <div className="flex items-center gap-2 px-2 py-1.5 bg-muted/30 rounded text-xs">
      {rule.style.fillColor && (
        <div
          className="w-4 h-4 rounded border border-foreground/20"
          style={{ backgroundColor: rule.style.fillColor }}
        />
      )}
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">{rule.name}</div>
        <div className="text-muted-foreground truncate">{ifcTypes}</div>
      </div>
    </div>
  );
}

// Editable custom rule
export interface CustomRuleItemProps {
  rule: GraphicOverrideRule;
  isEditing: boolean;
  onEdit: () => void;
  onSave: () => void;
  onUpdate: (updates: Partial<GraphicOverrideRule>) => void;
  onRemove: () => void;
}

export function CustomRuleItem({
  rule,
  isEditing,
  onEdit,
  onSave,
  onUpdate,
  onRemove,
}: CustomRuleItemProps) {
  const { t } = useTranslation(); // Extract IFC types
  const ifcTypes = useMemo(() => {
    if ('ifcTypes' in rule.criteria && rule.criteria.ifcTypes) {
      return rule.criteria.ifcTypes;
    }
    return [];
  }, [rule.criteria]);

  const handleIfcTypeChange = useCallback(
    (type: string) => {
      onUpdate({
        criteria: {
          type: 'ifcType',
          ifcTypes: [type],
          includeSubtypes: true,
        },
      });
    },
    [onUpdate]
  );

  const handleStyleChange = useCallback(
    (key: keyof GraphicStyle, value: string | number | undefined) => {
      onUpdate({
        style: {
          ...rule.style,
          [key]: value,
        },
      });
    },
    [rule.style, onUpdate]
  );

  if (!isEditing) {
    return (
      <div
        className="group flex items-center gap-2 px-2 py-1.5 bg-muted/30 rounded text-xs hover:bg-muted/50"
      >
        <button type="button" className="flex flex-1 min-w-0 items-center gap-2 text-left" onClick={onEdit}>
          <GripVertical className="h-3 w-3 text-muted-foreground" />
          {rule.style.fillColor && (
            <span className="w-4 h-4 rounded border border-foreground/20" style={{ backgroundColor: rule.style.fillColor }} />
          )}
          <span className="flex-1 min-w-0">
            <span className="block font-medium truncate">{rule.name}</span>
            <span className="block text-muted-foreground truncate">
              {ifcTypes.join(', ') || t('drawingUnderlay.settings.clickToEditPlaceholder')}
            </span>
          </span>
        </button>
        <IconButton
          label={t(rule.enabled ? 'drawingUnderlay.settings.disableRule' : 'drawingUnderlay.settings.enableRule', { name: rule.name })}
          variant="ghost"
          size="icon-sm"
          className="h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onUpdate({ enabled: !rule.enabled });
          }}
        >
          {rule.enabled ? (
            <Eye className="h-3 w-3" />
          ) : (
            <EyeOff className="h-3 w-3 text-muted-foreground" />
          )}
        </IconButton>
      </div>
    );
  }

  return (
    <div className="p-3 bg-muted/30 rounded-lg border space-y-3">
      {/* Name */}
      <div>
        <Label className="text-xs">{t('drawingUnderlay.settings.ruleNameLabel')}</Label>
        <Input
          aria-label={t('drawingUnderlay.settings.ruleNameLabel')}
          value={rule.name}
          onChange={(e) => onUpdate({ name: e.target.value })}
          className="h-8 text-sm mt-1"
        />
      </div>

      {/* IFC Class */}
      <div>
        <Label className="text-xs">{t('drawingUnderlay.settings.ifcClassLabel')}</Label>
        <Select
          value={ifcTypes[0] || ''}
          onValueChange={handleIfcTypeChange}
        >
          <SelectTrigger className="h-8 text-sm mt-1" aria-label={t('drawingUnderlay.settings.ifcClassLabel')}>
            <SelectValue placeholder={t('drawingUnderlay.settings.selectClassPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {COMMON_IFC_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {type}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Colors */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label className="text-xs">{t('drawingUnderlay.settings.fillColorLabel')}</Label>
          <div className="flex gap-1 mt-1">
            <input
              type="color"
              aria-label={t('drawingUnderlay.settings.fillColorPickerLabel')}
              value={rule.style.fillColor || '#808080'}
              onChange={(e) => handleStyleChange('fillColor', e.target.value)}
              className="w-8 h-8 rounded border cursor-pointer"
            />
            <Input
              aria-label={t('drawingUnderlay.settings.fillColorHexLabel')}
              value={rule.style.fillColor || '#808080'}
              onChange={(e) => handleStyleChange('fillColor', e.target.value)}
              className="h-8 text-xs font-mono flex-1"
            />
          </div>
        </div>
        <div>
          <Label className="text-xs">{t('drawingUnderlay.settings.strokeColorLabel')}</Label>
          <div className="flex gap-1 mt-1">
            <input
              type="color"
              aria-label={t('drawingUnderlay.settings.strokeColorPickerLabel')}
              value={rule.style.strokeColor || '#000000'}
              onChange={(e) => handleStyleChange('strokeColor', e.target.value)}
              className="w-8 h-8 rounded border cursor-pointer"
            />
            <Input
              aria-label={t('drawingUnderlay.settings.strokeColorHexLabel')}
              value={rule.style.strokeColor || '#000000'}
              onChange={(e) => handleStyleChange('strokeColor', e.target.value)}
              className="h-8 text-xs font-mono flex-1"
            />
          </div>
        </div>
      </div>

      {/* Line Weight - preset or custom mm value */}
      <div>
        <Label className="text-xs">{t('drawingUnderlay.settings.lineWeightLabel')}</Label>
        <div className="flex gap-2 mt-1">
          <Select
            value={typeof rule.style.lineWeight === 'string' ? rule.style.lineWeight : 'custom'}
            onValueChange={(v) => {
              if (v === 'custom') {
                handleStyleChange('lineWeight', 0.35); // Default to 0.35mm
              } else {
                handleStyleChange('lineWeight', v);
              }
            }}
          >
            <SelectTrigger className="h-8 text-sm flex-1" aria-label={t('drawingUnderlay.settings.lineWeightLabel')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LINE_WEIGHTS.map((w) => (
                <SelectItem key={w.value} value={w.value}>
                  {w.label}
                </SelectItem>
              ))}
              <SelectItem value="custom">{t('drawingUnderlay.settings.customLineWeightOption')}</SelectItem>
            </SelectContent>
          </Select>
          {typeof rule.style.lineWeight === 'number' && (
            <div className="flex items-center gap-1">
              <Input
                type="number"
                aria-label={t('drawingUnderlay.settings.customLineWeightInputLabel')}
                min={0.05}
                max={2}
                step={0.05}
                value={rule.style.lineWeight}
                onChange={(e) => handleStyleChange('lineWeight', parseFloat(e.target.value) || 0.35)}
                className="h-8 w-16 text-xs"
              />
              <span className="text-xs text-muted-foreground">{t('drawingUnderlay.settings.millimetersUnit')}</span>
            </div>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-2 border-t">
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          onClick={onRemove}
        >
          <Trash2 className="h-4 w-4 mr-1" />
          {t('common.delete')}
        </Button>
        <Button size="sm" onClick={onSave}>
          {t('common.done')}
        </Button>
      </div>
    </div>
  );
}
