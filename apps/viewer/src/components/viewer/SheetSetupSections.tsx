/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collapsible configuration sections and paper-size lookup extracted from
 * `SheetSetupPanel.tsx` for module-size compliance.
 */

import {
  ChevronDown,
  ChevronRight,
  Compass,
  Edit3,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  PAPER_SIZE_REGISTRY,
  type DrawingSheet,
  type TitleBlockLayout,
} from '@ifc-lite/drawing-2d';

const TITLE_BLOCK_LAYOUT_OPTIONS: { value: TitleBlockLayout; labelKey: TranslationKey }[] = [
  { value: 'standard', labelKey: 'sheetsPdf.sheetSetup.layoutStandard' },
  { value: 'extended', labelKey: 'sheetsPdf.sheetSetup.layoutExtended' },
  { value: 'compact', labelKey: 'sheetsPdf.sheetSetup.layoutCompact' },
];

/** Match an active sheet's dimensions back to its key in `PAPER_SIZE_REGISTRY`. */
export function findPaperSizeId(paper: { widthMm: number; heightMm: number } | undefined): string {
  if (!paper) return 'A3_LANDSCAPE';
  for (const [id, def] of Object.entries(PAPER_SIZE_REGISTRY)) {
    if (def.widthMm === paper.widthMm && def.heightMm === paper.heightMm) {
      return id;
    }
  }
  return 'A3_LANDSCAPE';
}

export interface SheetTitleBlockSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeSheet: DrawingSheet | null;
  onLayoutChange: (layout: string) => void;
  onOpenTitleBlockEditor?: () => void;
}

export function SheetTitleBlockSection({
  open,
  onOpenChange,
  activeSheet,
  onLayoutChange,
  onOpenTitleBlockEditor,
}: SheetTitleBlockSectionProps) {
  const { t } = useTranslation();

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors border-b">
          <span className="text-sm font-medium">{t('sheetsPdf.sheetSetup.titleBlockHeading')}</span>
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-4 py-3 space-y-3">
          <div>
            <Label className="text-xs">{t('sheetsPdf.sheetSetup.layoutLabel')}</Label>
            <Select
              value={activeSheet?.titleBlock.layout || 'standard'}
              onValueChange={onLayoutChange}
            >
              <SelectTrigger className="h-8 text-sm mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TITLE_BLOCK_LAYOUT_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {activeSheet && (
            <div className="text-xs text-muted-foreground">
              {t('sheetsPdf.sheetSetup.titleBlockDimensions', { width: activeSheet.titleBlock.widthMm, height: activeSheet.titleBlock.heightMm })}
              <br />
              {t('sheetsPdf.sheetSetup.fieldsConfigured', { count: activeSheet.titleBlock.fields.length })}
            </div>
          )}

          <Button variant="outline" size="sm" className="w-full" onClick={onOpenTitleBlockEditor}>
            <Edit3 className="h-4 w-4 mr-2" />
            {t('sheetsPdf.sheetSetup.editTitleBlockFieldsButton')}
          </Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export interface SheetScaleBarSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeSheet: DrawingSheet | null;
  onToggleScaleBar: () => void;
  onToggleNorthArrow: () => void;
}

export function SheetScaleBarSection({
  open,
  onOpenChange,
  activeSheet,
  onToggleScaleBar,
  onToggleNorthArrow,
}: SheetScaleBarSectionProps) {
  const { t } = useTranslation();

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors border-b">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-medium">{t('sheetsPdf.sheetSetup.scaleBarNorthArrowHeading')}</span>
          </div>
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-4 py-3 space-y-3">
          {/* Scale Bar Toggle */}
          <div className="flex items-center justify-between">
            <Label className="text-xs">{t('sheetsPdf.sheetSetup.scaleBarLabel')}</Label>
            <Switch
              checked={activeSheet?.scaleBar.visible ?? true}
              onCheckedChange={onToggleScaleBar}
            />
          </div>

          {/* North Arrow Toggle */}
          <div className="flex items-center justify-between">
            <Label className="text-xs">{t('sheetsPdf.sheetSetup.northArrowLabel')}</Label>
            <Switch
              checked={(activeSheet?.northArrow.style ?? 'simple') !== 'none'}
              onCheckedChange={onToggleNorthArrow}
            />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export interface SheetTemplatesSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeSheet: DrawingSheet | null;
  templateNameLabel: string;
  newTemplateName: string;
  onNewTemplateNameChange: (name: string) => void;
  onSaveTemplate: () => void;
  savedSheetTemplates: DrawingSheet[];
  onLoadTemplate: (id: string) => void;
  onDeleteTemplate: (id: string) => void;
}

export function SheetTemplatesSection({
  open,
  onOpenChange,
  activeSheet,
  templateNameLabel,
  newTemplateName,
  onNewTemplateNameChange,
  onSaveTemplate,
  savedSheetTemplates,
  onLoadTemplate,
  onDeleteTemplate,
}: SheetTemplatesSectionProps) {
  const { t } = useTranslation();

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors border-b">
          <span className="text-sm font-medium">{t('sheetsPdf.sheetSetup.savedTemplatesHeading')}</span>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {savedSheetTemplates.length}
            </span>
            {open ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            )}
          </div>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="px-4 py-3 space-y-3">
          {/* Save current as template */}
          <div className="flex gap-2">
            <Input
              placeholder={templateNameLabel}
              aria-label={templateNameLabel}
              value={newTemplateName}
              onChange={(e) => onNewTemplateNameChange(e.target.value)}
              className="h-8 text-sm flex-1"
            />
            <IconButton
              label={t('sheetsPdf.sheetSetup.saveTemplate')}
              variant="outline"
              size="sm"
              onClick={onSaveTemplate}
              disabled={!newTemplateName.trim() || !activeSheet}
            >
              <Save className="h-4 w-4" />
            </IconButton>
          </div>

          {/* Template list */}
          {savedSheetTemplates.length === 0 ? (
            <div className="text-xs text-muted-foreground text-center py-2">
              {t('sheetsPdf.sheetSetup.noSavedTemplates')}
            </div>
          ) : (
            <div className="space-y-1">
              {savedSheetTemplates.map((template) => (
                <div
                  key={template.id}
                  className="flex items-center justify-between px-2 py-1.5 bg-muted/30 rounded text-xs"
                >
                  <span className="truncate flex-1">{template.name}</span>
                  <div className="flex gap-1">
                    <IconButton
                      label={t('sheetsPdf.sheetSetup.loadTemplate', { name: template.name })}
                      variant="ghost"
                      size="icon-sm"
                      className="h-6 w-6"
                      onClick={() => onLoadTemplate(template.id)}
                    >
                      <Plus className="h-3 w-3" />
                    </IconButton>
                    <IconButton
                      label={t('sheetsPdf.sheetSetup.deleteTemplate', { name: template.name })}
                      variant="ghost"
                      size="icon-sm"
                      className="h-6 w-6 text-destructive hover:text-destructive"
                      onClick={() => onDeleteTemplate(template.id)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
