/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edit-mode toolbar (`EditToolbar`) and history controls (`UndoRedoButtons`)
 * for inline property/quantity/classification/material authoring.
 */

import { useCallback, useRef, useState } from 'react';
import { ChevronDown, Layers, Plus, Redo, Ruler, Tag, Undo, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { resolveReassignSchema, isReassignableElement } from '@/lib/ifc-class-reassign';
import { useViewerStore } from '@/store';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { InheritedSets } from '@/lib/properties/add-to-property-set';
import { NewPropertyDialog } from './property-editor-new-property-dialog';
import { AddQuantityDialog } from './property-editor-quantity-dialog';
import { AddClassificationDialog, AddMaterialDialog } from './property-editor-classification-material-dialogs';
import type { DialogControl } from './useDialogOpen';
import { ReassignClassDialog, ReassignBadge } from './property-editor-reassign-dialog';

interface EditToolbarProps {
  modelId: string;
  entityId: number;
  entityType: string;
  existingPsets: string[];
  existingQtos?: string[];
  schemaVersion?: string;
  inheritedFrom?: InheritedSets | null;
}

type Addable = 'property' | 'quantity' | 'classification' | 'material';
const ADDABLE: ReadonlyArray<{ kind: Addable; label: TranslationKey; Icon: LucideIcon }> = [
  { kind: 'property', label: 'propertyEditor.property.trigger', Icon: Plus },
  { kind: 'quantity', label: 'propertyEditor.quantity.trigger', Icon: Ruler },
  { kind: 'classification', label: 'propertyEditor.classification.trigger', Icon: Tag },
  { kind: 'material', label: 'propertyEditor.material.trigger', Icon: Layers },
];

/**
 * Edit mode toolbar with actions for adding properties, classifications,
 * materials, quantities, and class reassignment.
 */
export function EditToolbar({
  modelId,
  entityId,
  entityType,
  existingPsets,
  existingQtos,
  schemaVersion,
  inheritedFrom,
}: EditToolbarProps) {
  const canReassign = isReassignableElement(resolveReassignSchema(schemaVersion), entityType);
  const { t } = useTranslation();
  const [adding, setAdding] = useState<Addable | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const target = { modelId, entityId, entityType };
  const control = (kind: Addable): DialogControl => ({
    open: adding === kind,
    setOpen: (open) => setAdding(open ? kind : null),
    onCloseAutoFocus: (event) => { event.preventDefault(); addButton.current?.focus(); },
  });
  return (
    <div className="panel-container relative -mx-2 -mb-2 flex flex-col gap-2 bg-gradient-to-b from-muted/80 to-transparent px-3 py-2.5 first:-mt-2">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={addButton} variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {t('propertyEditor.add')}
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {ADDABLE.map(({ kind, label, Icon }) => (
                <DropdownMenuItem key={kind} className="gap-2" onSelect={() => setAdding(kind)}>
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {t(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {canReassign && (
            <ReassignClassDialog
              modelId={modelId}
              entityId={entityId}
              entityType={entityType}
              schemaVersion={schemaVersion}
            />
          )}
        </div>
        <UndoRedoButtons modelId={modelId} />
      </div>
      <NewPropertyDialog {...target} control={control('property')} existingPsets={existingPsets} schemaVersion={schemaVersion} inheritedFrom={inheritedFrom} />
      <AddQuantityDialog {...target} control={control('quantity')} existingQtos={existingQtos ?? []} />
      <AddClassificationDialog {...target} control={control('classification')} />
      <AddMaterialDialog {...target} control={control('material')} />
      {canReassign && <ReassignBadge modelId={modelId} entityId={entityId} entityType={entityType} />}
    </div>
  );
}

interface UndoRedoButtonsProps {
  modelId: string;
}

function UndoRedoButtons({ modelId }: UndoRedoButtonsProps) {
  const { t } = useTranslation();
  const canUndo = useViewerStore((s) => s.canUndo);
  const canRedo = useViewerStore((s) => s.canRedo);
  const undo = useViewerStore((s) => s.undo);
  const redo = useViewerStore((s) => s.redo);

  const normalizedModelId = modelId === 'legacy' ? '__legacy__' : modelId;

  const handleUndo = useCallback(() => {
    undo(normalizedModelId);
  }, [normalizedModelId, undo]);

  const handleRedo = useCallback(() => {
    redo(normalizedModelId);
  }, [normalizedModelId, redo]);

  return (
    <div className="flex items-center gap-1">
      <IconButton
        label={t('common.undo')}
        className="h-7 w-7"
        onClick={handleUndo}
        disabled={!canUndo(normalizedModelId)}
      >
        <Undo className="h-4 w-4" />
      </IconButton>
      <IconButton
        label={t('propertyEditor.history.redo')}
        className="h-7 w-7"
        onClick={handleRedo}
        disabled={!canRedo(normalizedModelId)}
      >
        <Redo className="h-4 w-4" />
      </IconButton>
    </div>
  );
}
