/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The question before a file is downloaded whose sizes, positions or values are or may be wrong because of a
 * unit or a scale (#16106). It reads the warnings of the finished export, so the bytes are the same with and without
 * it. Everything an export leaves out, rounds or writes in another form stays a message after the download.
 * Geometry-only files omit property values and their warnings (#16117).
 */

import type { ExportWarningCode } from '@ifc-lite/export';
import type { ConfirmOptions } from '@/components/ui/confirm-dialog';
import type { UseTranslationResult } from '@/i18n';
import { englishMessage, registerEnglish } from '@/i18n/registry';
import type { RefusalMessage } from '@/lib/refusal';
import { shownWarning, type ExportWarning } from '@/lib/export/shown-warning';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { useViewerStore } from '@/store';

/** `sizes`: of elements, or the place on the map. `values`: of properties, such as a mass, that are read in another unit. */
type Wrong = 'sizes' | 'values';

const WRONG: ReadonlyMap<string, Wrong> = new Map(Object.entries({
  deletedProjectElements: 'sizes', deletedProjectMap: 'sizes', deletedProjectUnknownUnit: 'sizes', deletedProjectMapUnknownUnit: 'sizes',
  georefSetsSessionEdited: 'sizes', georefSetsDifferentKind: 'sizes', georefSetsNoUnit: 'sizes', georefSetsNotRewritable: 'sizes',
  georefSetsOtherCopies: 'sizes', georefSetsExplicitUnit: 'sizes', georefSetsDeltaOnly: 'sizes',
  // The exporter reports `mergeUncoveredSchema` only for IFC4X3 and IFC5 models that it converts to another length unit.
  mergeUncoveredSchema: 'sizes', mergeImplicitMapUnit: 'sizes', mergeScaleLeft: 'sizes',
  anonymizeSeveralRoots: 'sizes',
  unwrittenUnit: 'values', unreadableUnit: 'values',
} satisfies Partial<Record<ExportWarningCode, Wrong>>).map(([code, wrong]) => [`exportWarning.${code}`, wrong]));

const VIEWER_WRONG: ReadonlyMap<string, Wrong> = new Map<string, Wrong>([
  ['exportWarning.sessionLeftOut', 'sizes'],
  ['exportWarning.sessionLeftOutWhy', 'sizes'],
  ['exportDialog.ifcxGeoref.epsgCode', 'sizes'],
  ['exportDialog.ifcxGeoref.geographic', 'sizes'],
  ['exportDialog.ifcxGeoref.mapUnit', 'sizes'],
  ['exportDialog.ifcxGeoref.incomplete', 'sizes'],
  ['exportDialog.ifcxGeoref.invalid', 'sizes'],
  ['exportDialog.ifcxGeoref.factors', 'sizes'],
  ['exportDialog.ifcxGeoref.recordEdits', 'sizes'],
  ['notices.export.serverLengthUnitNote', 'values'],
  ['exportWarning.cityJson.localFallback', 'sizes'],
]);

/** One file of the export. `models`: the id of its model, or for a merge the ids by the names the warnings give the models. */
export interface FileToExport { name: string; models: string | ReadonlyMap<string, string>; warnings: readonly ExportWarning[] }

/** The georeferencing edits by model, as they were when the export read them. */
type GeorefEdits = ReturnType<typeof useViewerStore.getState>['georefMutations'];

/** One sentence of a warning, and the id of the model it is about if that is known. */
type Statement = RefusalMessage & { modelId?: string };

/** The sentences of `warning`: its own, and those it quotes. A line of a merge has the name of its model around it. */
function* statements(warning: ExportWarning, models: FileToExport['models'], name = ''): Generator<Statement> {
  if (typeof warning === 'string' || !warning.message) return;
  const { message } = warning, { labelKey, params = {} } = message;
  yield { ...message, modelId: typeof models === 'string' ? models : models.get(name) };
  const named = labelKey === 'exportWarning.ofModel' ? String(params.model) : name;
  for (const value of Object.values(params)) if (typeof value === 'object' && value !== null && 'reason' in value) yield* statements(value, models, named);
}

/** Models that a merge keeps apart are right in the file, but some programs read all of them in the units of the first. */
function keptApart(units: unknown): Wrong | null {
  const differing = typeof units === 'object' && units && 'reason' in units ? String(units.reason) : String(units ?? '');
  if (/length|angle/.test(differing)) return 'sizes';
  return /area|volume/.test(differing) ? 'values' : null;
}

/** Whether the factors that were not written are all 1, which a map conversion without factors means too. */
function onlyFactorsOfOne(modelId: string | undefined, georef: GeorefEdits): boolean {
  const asked = modelId === undefined ? undefined : georef.get(modelId)?.mapConversion;
  return asked !== undefined && [asked.factorX, asked.factorY, asked.factorZ].every((factor) => factor == null || Number(factor) === 1);
}

/** What one sentence says is or may be wrong. Some depend on their values. */
function wrongInStatement({ labelKey, params = {}, modelId }: Statement, georef: GeorefEdits): Wrong | null {
  switch (labelKey) {
    case 'exportWarning.mergeFederated': return keptApart(params.units);
    // Area and volume are named only for a model that holds such values. Any other unit, such as of mass, force or
    // temperature, is named as soon as a model declares another one, as ordinary models do, so it stays a message.
    case 'exportWarning.mergeUnitsNotConverted': return /\b(AREA|VOLUME)UNIT\b/.test(String(params.units ?? '')) ? 'values' : null;
    // A map unit that the user cleared is not written either, but that is what they asked for.
    case 'exportWarning.georefMapUnit': return String(params.unit ?? '').trim() ? 'sizes' : null;
    case 'exportWarning.georefPartialFactors':
    case 'exportWarning.georefFactorsOnUnscaled':
    case 'exportWarning.georefScaledUndeclared': return onlyFactorsOfOne(modelId, georef) ? null : 'sizes';
    default: return WRONG.get(labelKey) ?? VIEWER_WRONG.get(labelKey) ?? null;
  }
}

function wrongIn(warning: ExportWarning, models: FileToExport['models'], georef: GeorefEdits): Wrong | null {
  const found = new Set([...statements(warning, models)].map((statement) => wrongInStatement(statement, georef)));
  return found.has('sizes') ? 'sizes' : found.has('values') ? 'values' : null;
}

/** Whether `warning` comes from a deleted IfcProject that Undo can still bring back: this one, in the model the line is about. */
function canUndo(warning: ExportWarning, models: FileToExport['models']): boolean {
  const state = useViewerStore.getState();
  return [...statements(warning, models)].some(({ labelKey, params = {}, modelId }) => {
    const project = /^exportWarning\.deletedProject/.test(labelKey) ? /^#(\d+)/.exec(String(params.project)) : null;
    if (!project || modelId === undefined) return false;
    // The warning has the number in the file. In a shared model that was joined, the project has another one.
    const store = state.models.get(modelId)?.ifcDataStore, joined = store && roomSymbolicSource(store);
    const deleted = joined ? joined.ownerIds.get(Number(project[1])) : Number(project[1]);
    // A step that a shared model took out of the history is not in this list; one that is can be undone.
    return (state.undoStacks.get(normalizeMutationModelId(state, modelId)) ?? [])
      .some(({ type, entityId }) => type === 'DELETE_ENTITY' && entityId === deleted);
  });
}

/** Ensure the lazy export-warnings English catalogue is loaded before reading `exportWarning.*` keys. */
export async function loadExportWarningsEnglish(): Promise<void> {
  if (!englishMessage('exportWarning.ask.sizesTitle') || !englishMessage('exportWarning.ask.valuesTitle')
    || !englishMessage('exportWarning.ask.intro') || !englishMessage('exportWarning.cityJson.localFallback')) {
    const { exportWarningsEn } = await import('@/i18n/catalogues/export-warnings.en');
    registerEnglish(exportWarningsEn);
  }
}

/**
 * Ask once for all `files`. `null`: the user cancelled. Otherwise the warnings of each file that were not in the
 * question, for the message after the download. An export without such a warning is not asked about. `georef` is taken
 * when the export starts: an edit made since then is not in the file. Undo is looked up now, as it is pressed after this.
 */
export async function askBeforeExport(
  files: readonly FileToExport[], georef: GeorefEdits, t: UseTranslationResult['t'], confirmDialog: (options: ConfirmOptions) => Promise<boolean>,
  scope: 'all' | 'sizes' = 'all',
  options?: { confirmLabel?: string; signal?: AbortSignal },
): Promise<ExportWarning[][] | null> {
  const judged = files.map(({ name, models, warnings }) => warnings
    .map((warning) => ({ name, models, warning, wrong: wrongIn(warning, models, georef) }))
    .filter(({ wrong }) => scope === 'all' || wrong !== 'values'));
  const asked = judged.flat().filter(({ wrong }) => wrong !== null);
  if (asked.length > 0) {
    await loadExportWarningsEnglish();
    if (!await confirmDialog({
      title: t(asked.some(({ wrong }) => wrong === 'sizes') ? 'exportWarning.ask.sizesTitle' : 'exportWarning.ask.valuesTitle'),
      description: t('exportWarning.ask.intro'),
      lines: asked.map(({ name, warning }) => {
        const line = shownWarning(warning, t);
        return files.length > 1 ? t('exportWarning.ofModel', { model: name, warning: line }) : line;
      }),
      note: asked.some(({ warning, models }) => canUndo(warning, models)) ? t('exportWarning.ask.undo') : undefined,
      confirmLabel: options?.confirmLabel ?? t('section2d.export.omission.continue'),
      ...(options?.signal && { signal: options.signal }),
    })) return null;
  }
  return judged.map((lines) => lines.filter(({ wrong }) => wrong === null).map(({ warning }) => warning));
}
