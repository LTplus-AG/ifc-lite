/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DrawingSettingsPanel - Full control over 2D drawing graphic styles
 *
 * Provides:
 * - Preset selection dropdown
 * - Custom rule editor
 * - Color, line weight, hatch controls
 */

import { useCallback, useState, useMemo } from 'react';
import { Palette, Plus, ChevronDown, ChevronRight, Check, Copy, PenTool, Flame, Building2, Wrench, Printer, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { GraphicOverrideRule } from '@ifc-lite/drawing-2d';
import { CustomRuleItem, PresetRuleItem } from './DrawingRuleItems';

// Icon mapping for presets
const PRESET_ICONS: Record<string, LucideIcon> = {
  Palette,
  PenTool,
  Flame,
  Building2,
  Wrench,
  Printer,
};

function PresetIcon({ iconName, className }: { iconName?: string; className?: string }) {
  const Icon = iconName ? PRESET_ICONS[iconName] : Palette;
  if (!Icon) return <Palette className={className} />;
  return <Icon className={className} />;
}

export function DrawingSettingsPanel() {
  const { t } = useTranslation(); const graphicOverridePresets = useViewerStore((s) => s.graphicOverridePresets);
  const activePresetId = useViewerStore((s) => s.activePresetId);
  const setActivePreset = useViewerStore((s) => s.setActivePreset);
  const customOverrideRules = useViewerStore((s) => s.customOverrideRules);
  const addCustomRule = useViewerStore((s) => s.addCustomRule);
  const updateCustomRule = useViewerStore((s) => s.updateCustomRule);
  const removeCustomRule = useViewerStore((s) => s.removeCustomRule);
  const overridesEnabled = useViewerStore((s) => s.overridesEnabled);
  const toggleOverridesEnabled = useViewerStore((s) => s.toggleOverridesEnabled);

  // Expanded sections
  const [presetsOpen, setPresetsOpen] = useState(true);
  const [customRulesOpen, setCustomRulesOpen] = useState(true);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);

  // Get the active preset's rules for display
  const activePreset = useMemo(() => {
    if (!activePresetId) return null;
    return graphicOverridePresets.find((p) => p.id === activePresetId) ?? null;
  }, [activePresetId, graphicOverridePresets]);

  // Add new custom rule
  const handleAddRule = useCallback(() => {
    const newRule: GraphicOverrideRule = {
      id: `custom-${Date.now()}`,
      name: 'New Rule',
      enabled: true,
      priority: customOverrideRules.length + 100, // Start after presets
      criteria: {
        type: 'ifcType',
        ifcTypes: ['IfcWall'],
        includeSubtypes: true,
      },
      style: {
        fillColor: '#808080',
        strokeColor: '#000000',
      },
    };
    addCustomRule(newRule);
    setEditingRuleId(newRule.id);
  }, [customOverrideRules.length, addCustomRule]);

  // Copy preset rules to custom rules for editing
  const handleCopyPresetToCustom = useCallback(() => {
    if (!activePreset) return;

    // Copy each rule from preset to custom with new IDs
    for (const rule of activePreset.rules) {
      const newRule: GraphicOverrideRule = {
        ...rule,
        id: `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        priority: customOverrideRules.length + 100,
      };
      addCustomRule(newRule);
    }

    // Clear preset selection and expand custom rules
    setActivePreset(null);
    setCustomRulesOpen(true);
  }, [activePreset, customOverrideRules.length, addCustomRule, setActivePreset]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* The inspector tab (#5495) carries the title; this row keeps only the
          functional enable/disable toggle, not a redundant close button. */}
      <div className="flex items-center justify-end px-4 py-2 border-b bg-muted/50">
        <Button
          variant="toggle"
          size="sm"
          aria-pressed={overridesEnabled}
          onClick={toggleOverridesEnabled}
          className="h-7 border border-input text-xs"
        >
          {t(overridesEnabled ? 'drawingUnderlay.settings.overridesEnabled' : 'drawingUnderlay.settings.overridesDisabled')}
        </Button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {/* Presets Section */}
        <Collapsible open={presetsOpen} onOpenChange={setPresetsOpen}>
          <CollapsibleTrigger asChild>
            <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors">
              <span className="text-sm font-medium">{t('drawingUnderlay.settings.presetsHeading')}</span>
              {presetsOpen ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="px-4 pb-3 space-y-1">
              {/* Built-in presets */}
              {graphicOverridePresets.map((preset) => (
                <button
                  key={preset.id}
                  className={`w-full flex items-center gap-2 px-2 py-1.5 rounded transition-colors text-sm ${
                    activePresetId === preset.id
                      ? 'bg-primary/10 text-primary'
                      : 'hover:bg-muted text-foreground'
                  }`}
                  onClick={() => setActivePreset(preset.id)}
                >
                  <div className={`w-6 h-6 rounded flex items-center justify-center ${activePresetId === preset.id ? 'bg-primary/20' : 'bg-muted'}`}>
                    <PresetIcon iconName={preset.icon} className="h-3.5 w-3.5" />
                  </div>
                  <span className="flex-1 text-left font-medium">{preset.name}</span>
                  {activePresetId === preset.id && <Check className="h-3.5 w-3.5" />}
                </button>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>

        {/* Active Preset Rules (read-only with edit option) */}
        {activePreset && activePreset.rules.length > 0 && (
          <div className="border-t">
            <div className="px-4 py-2 flex items-center justify-between">
              <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('drawingUnderlay.settings.activePresetRulesHeading', { name: activePreset.name })}</h3>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 text-xs"
                onClick={handleCopyPresetToCustom}
                title={t('drawingUnderlay.settings.copyToCustomTitle')}
              >
                <Copy className="h-3 w-3 mr-1" />
                {t('drawingUnderlay.settings.editAsCustomButton')}
              </Button>
            </div>
            <div className="px-4 pb-4 space-y-1">
              {activePreset.rules.map((rule) => (
                <PresetRuleItem key={rule.id} rule={rule} />
              ))}
            </div>
          </div>
        )}

        {/* Custom Rules Section */}
        <Collapsible open={customRulesOpen} onOpenChange={setCustomRulesOpen}>
          <div className="border-t">
            <CollapsibleTrigger asChild>
              <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors">
                <span className="text-sm font-medium">{t('drawingUnderlay.settings.customRulesHeading')}</span>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t('drawingUnderlay.settings.customRulesCount', { count: customOverrideRules.length })}
                  </span>
                  {customRulesOpen ? (
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  )}
                </div>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="px-4 pb-4 space-y-2">
                {customOverrideRules.length === 0 ? (
                  <div className="text-center py-4 text-muted-foreground text-sm">
                    {t('drawingUnderlay.settings.noCustomRules')}
                  </div>
                ) : (
                  customOverrideRules.map((rule) => (
                    <CustomRuleItem
                      key={rule.id}
                      rule={rule}
                      isEditing={editingRuleId === rule.id}
                      onEdit={() => setEditingRuleId(rule.id)}
                      onSave={() => setEditingRuleId(null)}
                      onUpdate={(updates) => updateCustomRule(rule.id, updates)}
                      onRemove={() => removeCustomRule(rule.id)}
                    />
                  ))
                )}

                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={handleAddRule}
                >
                  <Plus className="h-4 w-4 mr-2" />
                  {t('drawingUnderlay.settings.addCustomRuleButton')}
                </Button>
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      </div>
    </div>
  );
}
