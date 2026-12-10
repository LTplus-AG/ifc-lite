/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edit-mode toolbar (`EditToolbar`) and history controls (`UndoRedoButtons`)
 * for inline property/quantity/classification/material authoring.
 */

import { useCallback } from 'react';
import { Undo, Redo } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { resolveReassignSchema, isReassignableElement } from '@/lib/ifc-class-reassign';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import type { InheritedSets } from '@/lib/properties/add-to-property-set';
import { NewPropertyDialog } from './property-editor-new-property-dialog';
import { AddQuantityDialog } from './property-editor-quantity-dialog';
import { AddClassificationDialog, AddMaterialDialog } from './property-editor-classification-material-dialogs';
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
  return (
    <div className="panel-container relative -mx-3 -mt-3 mb-3 flex flex-col gap-2 border-b border-border bg-gradient-to-b from-muted/80 to-transparent px-3 pb-2.5 pt-3">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center overflow-hidden rounded-md bg-card shadow-sm ring-1 ring-border divide-x divide-border">
            <NewPropertyDialog
              modelId={modelId}
              entityId={entityId}
              entityType={entityType}
              existingPsets={existingPsets}
              schemaVersion={schemaVersion}
              inheritedFrom={inheritedFrom}
            />
            <AddQuantityDialog
              modelId={modelId}
              entityId={entityId}
              entityType={entityType}
              existingQtos={existingQtos ?? []}
            />
            <AddClassificationDialog
              modelId={modelId}
              entityId={entityId}
              entityType={entityType}
            />
            <AddMaterialDialog
              modelId={modelId}
              entityId={entityId}
              entityType={entityType}
            />
          </div>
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
      {canReassign && <ReassignBadge modelId={modelId} entityId={entityId} entityType={entityType} />}
    </div>
  );
}

interface UndoRedoButtonsProps {
  modelId: string;
}

export function UndoRedoButtons({ modelId }: UndoRedoButtonsProps) {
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
