/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real per-model export implementations for the Export modified IFC… flow, plus the
 * production `BuildArtifactsDeps` wiring. Kept out of `model-changes.ts` so that
 * module (and its unit tests) stay free of the browser renderer and the store
 * barrel — the pure `buildChangedArtifacts` takes these as injected deps.
 *
 * Both paths bake the model's pending edits (`applyMutations: true`,
 * `includeGeometry: true`) so the output is a full, round-trippable model with
 * changes applied — not a delta. The STEP path additionally splices any pending
 * schedule, but ONLY when handed real schedule state (the caller passes `null`
 * for every non-target model), which is the sole guard against injecting the
 * single global schedule into every exported file.
 */

import type { Ifc5ElementRef, Ifc5ExportResult, Ifc5LeftOutProperty, Ifc5LeftOutQuantity } from '@ifc-lite/export';
import { getLocale, localeCount, type TranslationKey } from '@/i18n';
import { resolve as translate } from '@/i18n/registry';
import { viewerDrawingAnnotations } from '@/lib/export/viewer-drawing-annotations';
import { ifcxGeorefEdits, ifcxGeorefNotes } from '@/lib/geo/georef-in-file';
import { prepareAppearanceSerialization } from '../appearance/serialization.js';
import { packagePortableIfcAsync } from './portable-ifc.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { hasScheduleChangesForModel, spliceScheduleIntoExport, type ExportResultLike } from '@/sdk/adapters/export-schedule-splice';
import { ensureModelExportReady } from '@/services/desktop-export';
import {
  georefReviewNotes,
  type ArtifactFile,
  type BuildArtifactsDeps,
  type ChangesExportArtifact,
  type IfcxExportInvocation,
  type SkippedModel,
  type StepExportInvocation,
} from './changed-artifacts.js';

/**
 * Export one model to STEP with its property/quantity/attribute/georef edits
 * applied, then splice the pending schedule when `invocation.scheduleState` is
 * non-null. Mirrors the single-model STEP branch of `ExportDialog`.
 */
export async function exportChangedModelToStep(
  modelId: string,
  dataStore: IfcDataStore,
  view: MutablePropertyView | undefined,
  invocation: StepExportInvocation,
): Promise<ChangesExportArtifact> {
  const { StepExporter, exportRefusalError, exportWarnings } = await import('@/lib/export/step-export-runtime');
  const serialized = prepareAppearanceSerialization(modelId, dataStore, view);
  const exporter = new StepExporter(dataStore, viewerDrawingAnnotations(modelId, dataStore, serialized.view));
  const preserveSource = invocation.schema === dataStore.schemaVersion
    && !(invocation.scheduleState && hasScheduleChangesForModel(modelId, invocation.scheduleState, dataStore, view))
    ? 'prefer' : false;
  const result = await exporter.exportAsync({
    schema: invocation.schema,
    includeGeometry: true,
    applyMutations: true,
    visibleOnly: false,
    georefMutations: invocation.georefMutations,
    preserveSource,
    description: invocation.description,
    application: 'ifc-lite',
    onWarnings: () => {},
  }).catch((error: unknown) => { throw exportRefusalError(error); });

  let exported: ExportResultLike = { content: result.content };
  if (invocation.scheduleState) {
    exported = spliceScheduleIntoExport(exported, modelId, dataStore, invocation.scheduleState, invocation.schema, view);
  }

  return { ...await packagePortableIfcAsync(modelId, exported.content, serialized.resources), scheduleWritten: exported.scheduleWritten, warnings: exportWarnings(result.stats) };
}

/**
 * Export one IFC5 model to IFCX with edits applied. Mirrors the (non
 * changes-only) IFC5 branch of `ExportDialog`, including materializing
 * GPU-instanced occurrences for the primary model. `withInstancedMeshes` is
 * dynamically imported so this module can be pulled into a Node test context
 * without loading the browser renderer.
 */
export async function exportChangedModelToIfcx(
  modelId: string,
  dataStore: IfcDataStore,
  view: MutablePropertyView | undefined,
  invocation: IfcxExportInvocation,
): Promise<ChangesExportArtifact> {
  const { exportModelIfcx } = await import('./model-ifcx-export');
  const result = await exportModelIfcx({
    modelId, dataStore, geometryResult: invocation.geometryResult, mutationView: view,
    idOffset: invocation.idOffset, maxExpressId: invocation.maxExpressId, models: invocation.models,
    options: { includeGeometry: true, includeProperties: true, applyMutations: true, visibleOnly: false,
      georefMutations: ifcxGeorefEdits(dataStore, invocation.georefMutations),
      stripPathPrefix: invocation.stripPathPrefix, onlyKnownProperties: false, author: 'ifc-lite' },
  });

  // An empty pset has no IFCX wire representation (#5201); the exporter
  // counts it instead of dropping it silently, and the count travels with
  // the artifact so the success toast can say so.
  return { content: result.content, ext: 'ifcx', mime: 'application/json', skippedCount: result.stats.skippedCount, elementNotes: ifcxElementNotes(result.stats, false), warnings: result.stats.warnings ?? [] };
}

/**
 * Toast suffix for property sets an IFCX export left out because the format
 * has no spelling for "this set exists with zero members" (#5201). Mirrors
 * the layer-publish report (`publish.ts`, #2277): counted, never silent.
 */
export function unrepresentedPsetsNote(count: number): string {
  if (count <= 0) return '';
  return ` — ${translate('notices.export.emptySets', { count })}`;
}

/**
 * Toast suffix for official IFCX property keys (`bsi::ifc::prop::<Name>`) that
 * two psets on one entity disagreed on while only the flat key was written,
 * so one value is not in the file (#5376). Full-fidelity exports also write
 * the pset-qualified key and lose nothing, so only lost values are counted.
 */
export function lostPropertyCollisionsNote(collisions: readonly { valueLost: boolean }[]): string {
  const lost = collisions.filter((c) => c.valueLost).length;
  if (lost === 0) return '';
  return ` — ${translate('notices.export.sharedNames', { count: lost })}`;
}

/**
 * Toast suffix for integers beyond 2^53 whose session value was already
 * rounded, so the file does not have the exact integer (#14585). One written
 * with every digit is not a loss, so it is not counted.
 */
export function roundedIntegersNote(rounded: readonly { valueLost: boolean }[]): string {
  const lost = rounded.filter((r) => r.valueLost).length;
  if (lost === 0) return '';
  return ` — ${translate('notices.export.roundedIntegers', { count: lost })}`;
}

/** How many elements or quantities a note names; it always gives the full number. */
const NAMED_ELEMENTS = 5;

function namesOf(elements: readonly Ifc5ElementRef[]): string {
  const named = elements.slice(0, NAMED_ELEMENTS).map(({ entityId, name }) => name || `#${entityId}`).join(', ');
  const more = elements.length - NAMED_ELEMENTS;
  return more > 0 ? `${named} ${translate('exportDialog.warningsMore', localeCount(getLocale(), more))}` : named;
}

/** Each name once, as many elements can lack the same one. */
function distinctNames(all: readonly string[]): string {
  const names = [...new Set(all)];
  return names.slice(0, NAMED_ELEMENTS).join(', ') + (names.length > NAMED_ELEMENTS ? ', …' : '');
}

/** The properties an IFCX file lacks because of their unit or value, in one sentence (#14990). */
export function propertyNotes(leftOut: readonly Ifc5LeftOutProperty[]): string[] {
  return leftOut.length ? [translate('notices.export.propertiesLeftOut', { count: leftOut.length, names: distinctNames(leftOut.map(({ propertyName }) => propertyName)) })] : [];
}

/** Why a quantity could not be written, in the order the notes are shown. */
const QUANTITY_REASONS = [
  ['unknown-unit', 'notices.export.quantityReason.unknownUnit'],
  ['name-taken', 'notices.export.quantityReason.nameTaken'],
  ['grouped', 'notices.export.quantityReason.grouped'],
  ['unreadable', 'notices.export.quantityReason.unreadable'],
  ['not-writable', 'notices.export.quantityReason.notWritable'],
] as const satisfies readonly (readonly [Ifc5LeftOutQuantity['reason'], TranslationKey])[];

/**
 * The quantities an IFCX file lacks, one sentence for each reason (#14955, #15039): those without an official IFC5
 * name, which the "known properties" option leaves out, and those that could not be written at all.
 */
export function quantityNotes(leftOut: readonly Ifc5LeftOutQuantity[]): string[] {
  const note = (key: 'notices.export.quantitiesUnnamed' | 'notices.export.quantitiesLeftOut', reason: Ifc5LeftOutQuantity['reason'], more: Record<string, string>): string[] => {
    const rows = leftOut.filter((quantity) => !quantity.warning && quantity.reason === reason);
    if (!rows.length) return [];
    return [translate(key, { count: rows.length, names: distinctNames(rows.map(({ quantityName }) => quantityName)), ...more })];
  };
  return [
    ...leftOut.flatMap(({ warning }) => warning ? [warning] : []),
    ...note('notices.export.quantitiesUnnamed', 'no-official-name', { option: translate('exportDialog.onlyKnownPropertiesLabel') }),
    ...QUANTITY_REASONS.flatMap(([reason, key]) => note('notices.export.quantitiesLeftOut', reason, { reason: translate(key) })),
  ];
}

/**
 * What an IFCX file lacks of the model's elements and georeferencing, one sentence each; empty when nothing is missing (#14869). A
 * changes-only file is laid over the source, which keeps its parametric data, so that is no loss there.
 */
export function ifcxElementNotes(
  { leftOutElements, parametricDataLeftOut, globalIdsLeftOut, groupMembersLeftOut, quantitiesLeftOut, georeferencingLeftOut, propertiesLeftOut, serverLengthUnitNote }: Pick<Ifc5ExportResult['stats'], 'leftOutElements' | 'parametricDataLeftOut' | 'globalIdsLeftOut' | 'groupMembersLeftOut' | 'quantitiesLeftOut' | 'georeferencingLeftOut' | 'propertiesLeftOut' | 'serverLengthUnitNote'>,
  changesOnly: boolean,
): string[] {
  const notes = [
    ['notices.export.openingsLeftOut', leftOutElements.filter(element => element.reason === 'opening')],
    ['notices.export.hostedFeaturesLeftOut', leftOutElements.filter(element => element.reason === 'host-excluded')],
    ['notices.export.typesLeftOut', leftOutElements.filter(element => element.reason === 'changed-type')],
    ['notices.export.typesNotWritten', leftOutElements.filter(element => element.reason === 'type')],
    ['notices.export.parametricLeftOut', changesOnly ? [] : parametricDataLeftOut],
    ['notices.export.globalIdsLeftOut', globalIdsLeftOut],
    ['notices.export.groupMembersLeftOut', groupMembersLeftOut],
  ] as const;
  return [...notes.flatMap(([key, elements]) => elements.length ? [translate(key, { count: elements.length, names: namesOf(elements) })] : []), ...quantityNotes(quantitiesLeftOut), ...propertyNotes(propertiesLeftOut),
    ...ifcxGeorefNotes(georeferencingLeftOut).map((note) => translate(note)),
    ...(serverLengthUnitNote ? [translate('notices.export.serverLengthUnitNote')] : [])];
}

/** Why models have no file, for the toast that names one reason: a failed export before a deliberate omission. */
export function skipReason(skipped: readonly SkippedModel[]): string {
  return (skipped.find(model => !model.deliberate) ?? skipped[0])?.reason ?? '';
}

/**
 * What an Export modified IFC run leaves out, for its result toast; empty when nothing is. It adds the reason of a
 * deliberate omission that `skipReason` does not name because another model failed.
 */
export function leftOutNote(
  files: readonly Pick<ArtifactFile, 'base' | 'skippedCount' | 'elementNotes' | 'georefLeftOut' | 'omittedGeorefRecords' | 'scheduleLeftOut'>[],
  skipped: readonly SkippedModel[],
  scheduleRefused: string | null = null,
): string {
  const shown = skipReason(skipped);
  const reasons = [
    ...files.flatMap(file => [...georefReviewNotes(file), file.scheduleLeftOut]
      .filter((note): note is NonNullable<typeof note> => note !== null)
      .map(note => translate(note))
      .filter(note => !file.elementNotes.includes(note))),
    ...skipped.flatMap(model => model.deliberate ? [model.reason] : []),
  ];
  if (
    scheduleRefused
    && skipped.some(model => model.reason.includes(scheduleRefused))
    && !shown.includes(scheduleRefused)
    && !reasons.some(reason => reason.includes(scheduleRefused))
  ) {
    reasons.push(scheduleRefused);
  }
  return unrepresentedPsetsNote(files.reduce((n, file) => n + file.skippedCount, 0))
    + [...new Set(reasons)].filter(reason => !skipped.length || reason !== shown).map(reason => ` — ${reason}`).join('')
    + files.flatMap(file => file.elementNotes.map(note => ` — ${files.length > 1 ? `${file.base}: ` : ''}${note}`)).join('');
}

/** Production dependency set for `buildChangedArtifacts`. */
export const defaultBuildArtifactsDeps: BuildArtifactsDeps = {
  resolveStepDataStore: ensureModelExportReady,
  exportStep: exportChangedModelToStep,
  exportIfcx: exportChangedModelToIfcx,
};
