/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The question before a file is downloaded whose sizes, positions or values are or may be wrong (#16106).
 * It reads the warnings of the finished export, so the bytes are the same with and without it. Everything
 * an export leaves out, rounds or writes in another form stays a message after the download.
 */

import type { ExportWarningCode } from '@ifc-lite/export';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { UseTranslationResult } from '@/i18n';
import { shownWarning, type ExportWarning } from '@/lib/export/shown-warning';
import { getModelForRef, normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { useViewerStore } from '@/store';

const DELETED_PROJECT = [
  'deletedProjectElements', 'deletedProjectMap', 'deletedProjectUnknownUnit', 'deletedProjectMapUnknownUnit',
] as const satisfies readonly ExportWarningCode[];

/** Sizes, or the place on the map. */
const WRONG_SIZES = [
  ...DELETED_PROJECT, 'mergeUncoveredSchema', 'mergeScaleLeft',
  'georefSetsSessionEdited', 'georefSetsDifferentKind', 'georefSetsNoUnit', 'georefSetsNotRewritable',
  'georefSetsOtherCopies', 'georefSetsExplicitUnit', 'georefSetsDeltaOnly',
] as const satisfies readonly ExportWarningCode[];

/** Values of properties, such as a mass, that are read in another unit. */
const WRONG_VALUES = ['unwrittenUnit', 'unreadableUnit', 'mergeUnitsNotConverted'] as const satisfies readonly ExportWarningCode[];

/** Whether `warning`, or one that it quotes (a line of a merge names its model around it), is one of `codes`. */
function says(warning: ExportWarning, codes: readonly ExportWarningCode[]): boolean {
  if (typeof warning === 'string' || !warning.message) return false;
  const { labelKey, params = {} } = warning.message;
  return codes.some((code) => labelKey === `exportWarning.${code}`)
    || Object.values(params).some((value) => typeof value === 'object' && value !== null && says(value, codes));
}

const asksFirst = (warning: ExportWarning): boolean => says(warning, WRONG_SIZES) || says(warning, WRONG_VALUES);

/** The warnings that were not in the question, for the message after the download. */
export const warningsNotAsked = (warnings: readonly ExportWarning[]): ExportWarning[] => warnings.filter((warning) => !asksFirst(warning));

/** Whether Undo still holds the deletion of an IfcProject of this model. */
function canUndoProjectDeletion(modelId: string): boolean {
  const state = useViewerStore.getState(), key = normalizeMutationModelId(state, modelId);
  const store = getModelForRef(state, key)?.ifcDataStore;
  return (state.undoStacks.get(key) ?? []).some(({ type, entityId }) => type === 'DELETE_ENTITY'
    && (state.removedNewEntities.get(`${key}:${entityId}`)?.type ?? store?.entities.getTypeName(entityId))?.toUpperCase() === 'IFCPROJECT');
}

/** One file of the export, with the models it is made of. */
export interface FileToExport { name: string; modelIds: readonly string[]; warnings: readonly ExportWarning[] }

/** Ask once for all `files`. True: download them. An export without such a warning is not asked about. */
export async function confirmExport(files: readonly FileToExport[], t: UseTranslationResult['t']): Promise<boolean> {
  const asked = files.flatMap(({ name, modelIds, warnings }) =>
    warnings.filter(asksFirst).map((warning) => ({ name, modelIds, warning })));
  if (asked.length === 0) return true;
  const undoable = asked.some(({ modelIds, warning }) => says(warning, DELETED_PROJECT) && modelIds.some(canUndoProjectDeletion));
  return confirmDialog({
    title: t(asked.some(({ warning }) => says(warning, WRONG_SIZES)) ? 'exportWarning.ask.sizesTitle' : 'exportWarning.ask.valuesTitle'),
    description: t('exportWarning.ask.intro'),
    lines: asked.map(({ name, warning }) => {
      const line = shownWarning(warning, t);
      return files.length > 1 ? t('exportWarning.ofModel', { model: name, warning: line }) : line;
    }),
    note: undoable ? t('exportWarning.ask.undo') : undefined,
    confirmLabel: t('section2d.export.omission.continue'),
  });
}
