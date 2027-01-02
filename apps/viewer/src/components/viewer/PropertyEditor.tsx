/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStoreyAttachmentDisplay } from '@/store/slices/mutationRuntimeBridge.entry';
/**
 * Property Editor component for editing IFC property values inline.
 * Includes schema-aware property addition with IFC4 standard validation.
 *
 * Pure value parsing/formatting helpers live in `property-editor-values.ts`,
 * the edit-mode toolbar lives in `PropertyEditToolbar.tsx`, and the
 * schema-aware "add" dialogs (#5812: labelling every field with `Field`/
 * `aria-label`) live in sibling files (`property-editor-new-property-dialog.tsx`,
 * `property-editor-quantity-dialog.tsx`,
 * `property-editor-classification-material-dialogs.tsx`, and
 * `property-editor-reassign-dialog.tsx`). Consumers' existing imports from
 * `./PropertyEditor` (`EditToolbar`, `AddMaterialDialog`, and value helpers)
 * are re-exported below.
 */

import { useState, useCallback, useRef } from 'react';
import { X, Trash2, PenLine, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { PlainButton } from '@/components/ui/plain-button';
import { useViewerStore } from '@/store';
import { cn } from '@/lib/utils';
import { useEditMarks } from './properties/EditMarks';
import { PropertyValueType } from '@ifc-lite/data';
import { useTranslation } from '@/i18n';
import { INLINE_VALUE_TYPES } from './property-editor-options';
import { PropertyBooleanChoices } from './PropertyBooleanChoices';
import { overrideInheritedProperty } from '@/lib/properties/add-to-property-set';
import {
  detectValueType,
  formatDisplayValue,
  formatValue,
  getTypeNameKey,
  PARSE_INVALID,
  parseValue,
} from './property-editor-values';
export { getTypeNameKey, PARSE_INVALID, parseValue } from './property-editor-values';
export { EditToolbar } from './PropertyEditToolbar';
export { AddMaterialDialog } from './property-editor-classification-material-dialogs';

// ── Edit-deck button styling ────────────────────────────────────────────────
// Data-enrichment actions (Property / Quantity / Classification / Material)
// live as quiet icon keys inside one segmented control — discoverable via
// tooltip, compact enough to leave room for the headline action. Exported:
// the four dialog files above render this same trigger style.
export const EDIT_TOOL_CLS =
  'h-7 w-8 rounded-none border-0 bg-transparent text-muted-foreground shadow-none transition-colors hover:bg-active-surface hover:text-active focus-visible:bg-active-surface';

interface PropertyEditorProps {
  modelId: string;
  entityId: number;
  psetName: string;
  propName: string;
  currentValue: unknown;
  currentType?: PropertyValueType;
  editScope?: PropertyEditScope;
  onClose?: () => void;
}

export interface PropertyEditScope {
  mode: 'type' | 'inherited';
  typeEntityName: string;
  typeName: string;
  affectedCount: number;
  /** For an inherited value: the selected occurrence, which can take an override of its own. */
  occurrenceId?: number;
}

/**
 * Inline property value editor with pen icon on the right.
 * Supports keyboard: Enter to save, Escape to cancel.
 */
export function PropertyEditor({
  modelId,
  entityId,
  psetName,
  propName,
  currentValue,
  currentType = PropertyValueType.String,
  editScope,
  onClose,
}: PropertyEditorProps) {
  const { t } = useTranslation();
  const setProperty = useViewerStore((s) => s.setProperty);
  const deleteProperty = useViewerStore((s) => s.deleteProperty);
  const bumpMutationVersion = useViewerStore((s) => s.bumpMutationVersion);

  const [value, setValue] = useState<string>(formatValue(currentValue));
  const [valueType, setValueType] = useState<PropertyValueType>(detectValueType(currentValue, currentType));
  const marks = useEditMarks();
  const [isEditing, setIsEditing] = useState(false);
  const [showScopeConfirm, setShowScopeConfirm] = useState(false);
  const focusedEditRef = useRef(false);
  const editInputRef = useCallback((node: HTMLInputElement | null) => {
    if (node && !focusedEditRef.current) {
      focusedEditRef.current = true;
      node.focus();
      node.select();
    } else if (!node) {
      focusedEditRef.current = false;
    }
  }, []);
  const initialValue = formatValue(currentValue);
  const initialType = detectValueType(currentValue, currentType);
  const isUnchanged = valueType === initialType && (value === initialValue || parseValue(value, valueType) === currentValue); // '1.50' is 1.5

  const commitSave = useCallback(() => {
    const parsedValue = parseValue(value, valueType);
    if (parsedValue === PARSE_INVALID) {
      return toast.error(t('propertyEditor.inline.invalid', { value, type: t(getTypeNameKey(valueType)) }));
    }
    setProperty(modelId === 'legacy' ? '__legacy__' : modelId, entityId, psetName, propName, parsedValue, valueType);
    bumpMutationVersion();
    setShowScopeConfirm(false);
    setIsEditing(false);
    onClose?.();
  }, [modelId, entityId, psetName, propName, value, valueType, setProperty, bumpMutationVersion, onClose, t]);

  /** The inherited value stays on the type; the selected occurrence takes this one in its own set (#9296). */
  const commitOverride = useCallback(() => {
    const parsedValue = parseValue(value, valueType);
    if (parsedValue === PARSE_INVALID || editScope?.occurrenceId === undefined) return;
    const target = { modelId: modelId === 'legacy' ? '__legacy__' : modelId, occurrenceId: editScope.occurrenceId, typeId: entityId, typeName: editScope.typeName };
    const done = overrideInheritedProperty(useViewerStore.getState(), target, psetName, { name: propName, value: parsedValue, type: valueType });
    if (!done.ok) return void toast.error(t('propertyEditor.property.inheritedNotCopyable', { psetName, typeName: target.typeName, names: done.uncopyable.join(', ') }));
    bumpMutationVersion(); setShowScopeConfirm(false); setIsEditing(false); onClose?.();
  }, [modelId, entityId, psetName, propName, value, valueType, editScope, bumpMutationVersion, onClose, t]);

  const handleSave = useCallback(() => {
    // An unchanged value records nothing: no undo entry, no cleared redo (#5872).
    if (isUnchanged) { setShowScopeConfirm(false); setIsEditing(false); onClose?.(); return; }
    if (editScope && !showScopeConfirm) {
      setShowScopeConfirm(true);
      return;
    }
    commitSave();
  }, [editScope, showScopeConfirm, isUnchanged, commitSave, onClose]);

  const handleDelete = useCallback(() => {
    // Normalize model ID for legacy models
    let normalizedModelId = modelId;
    if (modelId === 'legacy') {
      normalizedModelId = '__legacy__';
    }

    deleteProperty(normalizedModelId, entityId, psetName, propName);
    bumpMutationVersion();
    setShowScopeConfirm(false);
    setIsEditing(false);
    onClose?.();
  }, [modelId, entityId, psetName, propName, deleteProperty, bumpMutationVersion, onClose]);

  const handleCancel = useCallback(() => {
    setValue(formatValue(currentValue));
    setValueType(detectValueType(currentValue, currentType));
    setShowScopeConfirm(false);
    setIsEditing(false);
    onClose?.();
  }, [currentValue, currentType, onClose]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (showScopeConfirm) {
        setShowScopeConfirm(false);
      } else {
        handleCancel();
      }
    }
  }, [handleSave, handleCancel, showScopeConfirm]);

  const attachment = psetName === 'IfcLite_StoreyAttachment'
    ? readStoreyAttachmentDisplay(useViewerStore.getState(), modelId, entityId, currentValue, t, propName) : null;
  const displayValue = attachment?.text ?? formatDisplayValue(currentValue, t);

  // Non-editing view: value with pen icon on right (always visible)
  if (!isEditing) {
    return (
      <div className="group/edit flex items-center gap-2 min-w-0">
        <PlainButton
          className={cn('font-mono text-foreground select-all break-words flex-1 min-w-0 cursor-text border-0 bg-transparent p-0 text-left focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:ring-0', marks.value)}
          onClick={() => setIsEditing(true)}
          title={t('propertyEditor.inline.clickToEdit')}
          aria-label={`${propName}: ${displayValue}`}
        >
          {displayValue}
        </PlainButton>
        <IconButton
          label={t('propertyEditor.inline.editProperty')}
          tooltipSide="left"
          className={cn('h-5 w-5 shrink-0 hover:bg-accent hover:text-foreground', marks.pencil)}
          onClick={() => setIsEditing(true)}
        >
          <PenLine className="h-3 w-3" />
        </IconButton>
      </div>
    );
  }

  // Editing view: inline input with type selector and action buttons
  return (
    <div className="flex flex-col gap-2 p-2 -mx-2 bg-overlay-accent-soft border border-overlay-accent/40 rounded">
      {/* Value input */}
      <div className="flex items-center gap-2">
        {valueType === PropertyValueType.Boolean || valueType === PropertyValueType.Logical ? (
          <PropertyBooleanChoices value={value} onChange={(next) => {
            setValue(next);
            if (showScopeConfirm) setShowScopeConfirm(false);
          }} />
        ) : (
          <Input
            ref={editInputRef}
            aria-label={propName}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (showScopeConfirm) setShowScopeConfirm(false);
            }}
            onKeyDown={handleKeyDown}
            className="h-7 text-xs font-mono flex-1 bg-card"
            placeholder={t('propertyEditor.inline.enterValue')}
            type={valueType === PropertyValueType.Real || valueType === PropertyValueType.Integer ? 'number' : 'text'}
            step={valueType === PropertyValueType.Real ? 'any' : undefined}
          />
        )}

        {/* Action buttons */}
        <IconButton
          label={editScope && !showScopeConfirm && !isUnchanged ? t('propertyEditor.inline.reviewScope') : t('propertyEditor.inline.save')}
          className="h-6 w-6 hover:bg-ok-surface"
          onClick={handleSave}
        >
          <Check className="h-3.5 w-3.5 text-ok" />
        </IconButton>
        <IconButton
          label={t('propertyEditor.inline.cancel')}
          className="h-6 w-6 hover:bg-muted"
          onClick={handleCancel}
        >
          <X className="h-3.5 w-3.5 text-muted-foreground" />
        </IconButton>
        <IconButton
          label={t('propertyEditor.inline.delete')}
          className="h-6 w-6 hover:bg-danger-surface"
          onClick={handleDelete}
        >
          <Trash2 className="h-3.5 w-3.5 text-danger" />
        </IconButton>
      </div>

      {/* Type selector - always visible */}
      <div className="flex flex-wrap gap-0.5 self-start rounded-md border p-0.5">
        {INLINE_VALUE_TYPES.map(({ type, labelKey }) => (
          <Button
            key={type}
            variant="toggle"
            size="sm"
            aria-pressed={valueType === type}
            className="h-5 px-2 text-2xs"
            onClick={() => {
              setValueType(type);
              if (showScopeConfirm) setShowScopeConfirm(false);
              // Convert value if switching to/from boolean
              if (type === PropertyValueType.Boolean) {
                const boolVal = value.toLowerCase() === 'true' || value === '1' || value === 'yes';
                setValue(boolVal ? 'true' : 'false');
              }
            }}
          >
            {t(labelKey)}
          </Button>
        ))}
      </div>

      {showScopeConfirm && editScope && (
        <div className="border border-active-border/50 bg-card/75 px-2.5 py-2 text-2xs">
          <div className="font-medium text-foreground">
            {editScope.mode === 'type'
              ? t('propertyEditor.inline.scopeType', { typeEntityName: editScope.typeEntityName })
              : t('propertyEditor.inline.scopeInherited', { typeEntityName: editScope.typeEntityName })}
          </div>
          <div className="mt-0.5 text-muted-foreground">
            {t('propertyEditor.inline.scopeImpact', { count: editScope.affectedCount })}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-6 rounded-none border-active-border text-2xs uppercase tracking-wide hover:bg-active-surface"
              onClick={commitSave}
            >
              {t('propertyEditor.inline.applyToType')}
            </Button>
            {editScope.mode === 'inherited' && editScope.occurrenceId !== undefined && (
              <Button variant="outline" size="sm" className="h-6 rounded-none text-2xs uppercase tracking-wide" onClick={commitOverride}>
                {t('propertyEditor.inline.overrideOnElement')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 rounded-none px-2 text-2xs uppercase tracking-wide"
              onClick={() => setShowScopeConfirm(false)}
            >
              {t('propertyEditor.inline.keepEditing')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
