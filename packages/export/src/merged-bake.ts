/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcParser } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { changedValueDetails, type ChangedValue } from './changed-integer-values.js';
import type { MergeModelInput } from './merged-exporter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { hasGeorefEdits, isGeorefRefusal } from './step-coordinate-options.js';
import { StepExporter } from './step-exporter.js';
import { georefRefusal, leftOutDetail, modelWarningDetails, type ExportWarningDetail } from './export-warning-details.js';

/**
 * True when a mutation view carries pending edits the exporter would bake.
 *
 * Keys off the view's *current overlay footprint* (`hasPendingChanges`), not the
 * append-only mutation history: the history never shrinks, so an
 * edited-then-undone model would keep reporting changes and force a redundant
 * re-bake. `hasPendingChanges` is a conservative over-approximation (the safe
 * direction here — under-reporting would silently drop edits). Falls back to the
 * legacy history/new-entity check for views that predate the method.
 */
function viewHasMutations(view: MutablePropertyView | undefined): boolean {
  if (!view) return false;
  if (typeof view.hasPendingChanges === 'function') {
    // An active name-wide delete can reach an empty file set absent from the property view.
    return view.hasPendingChanges() || view.getMutations?.().some(
      row => !row.undone && row.type === 'DELETE_PROPERTY_SET' && row.setGlobalId === undefined,
    ) === true;
  }
  // Legacy fallback (older MutablePropertyView without hasPendingChanges).
  const muts = typeof view.getMutations === 'function' ? view.getMutations() : [];
  if (muts.length > 0) return true;
  const created = typeof view.getNewEntities === 'function' ? view.getNewEntities() : [];
  return created.length > 0;
}

const GEOREF_NOT_WRITTEN = 'Georeferencing edits were not written.';

/**
 * The name a merge warning gives `model`, unique among `models` (ids unique) since the warnings reach a
 * de-duplicated list: use its name, id, or input index, in that order. Use `base (id)` when another model has
 * that base or that base is another model's `base (id)` ("Same (a)"). An id holding `(`, `)` or `"` is written as
 * a JSON string, so `base (id)` always reads back to one id and two qualified labels never agree.
 */
export function mergeWarningLabel(model: Pick<MergeModelInput, 'id' | 'name'>, models: readonly Pick<MergeModelInput, 'id' | 'name'>[]): string {
  const base = (entry: Pick<MergeModelInput, 'id' | 'name'>) => {
    if (entry.name.trim()) return entry.name;
    if (entry.id.trim()) return entry.id;
    const index = models.findIndex(other => other.id === entry.id);
    return index < 0 ? 'Unnamed model' : `Model ${index}`;
  };
  const qualified = (entry: Pick<MergeModelInput, 'id' | 'name'>) => `${base(entry)} (${/[()"]/.test(entry.id) ? JSON.stringify(entry.id) : entry.id})`;
  const label = base(model);
  return models.some(other => other.id !== model.id && (base(other) === label || qualified(other) === label))
    ? qualified(model) : label;
}

/** True when `model` carries edits that only a bake through {@link StepExporter} can apply. */
export function needsBake(model: MergeModelInput): boolean {
  return viewHasMutations(model.mutationView) || hasGeorefEdits(model.georefMutations);
}

/** A changed value of one model, with the entry for its line: the merge lists both only if its file holds the value. */
export interface BakedChange extends ChangedValue { readonly detail?: ExportWarningDetail }

/**
 * Bake each model's pending edits into its source bytes before merging.
 *
 * A model that {@link needsBake} is run through {@link StepExporter} in its own
 * source schema (mutations and georeference edits applied, geometry + quantities
 * kept), except an IFC2X3 source with georeference edits, which cannot hold them
 * and so converts to `targetSchema` here. The resulting bytes are re-parsed into
 * a fresh data store. The merge pipeline then sees the edited entities as
 * ordinary source, so unit-aware federation, GlobalId reconciliation and id
 * offsetting are unaffected. Models without edits pass through untouched (no
 * export/parse cost).
 *
 * A georeference edit the exporter refuses (a partial position) or that
 * `targetSchema` cannot hold (IFC2X3) is left out and named in `warnings`, as
 * single-model export does; so is one it wrote only in part. `warnings` also
 * names every other edit the bake refused, every record a deletion or a retype
 * took with it, and every repeated id it dropped a record for (#14870). A value
 * the bake wrote rounded is in `changedValues`, by model: the merge names only
 * those its finished file holds (#14819).
 */
export async function bakeMutatedModels(models: readonly MergeModelInput[], targetSchema: IfcSchemaVersion): Promise<{ models: MergeModelInput[]; warnings: string[]; warningDetails: ExportWarningDetail[]; changedValues: Map<string, BakedChange[]> }> {
  const baked: MergeModelInput[] = [];
  const warnings: string[] = [];
  const warningDetails: ExportWarningDetail[] = [];
  const changedValues = new Map<string, BakedChange[]>();
  let parser: IfcParser | null = null;
  for (const model of models) {
    const label = mergeWarningLabel(model, models);
    const leaveOutGeoref = (refusal: Error): void => {
      const line = `${GEOREF_NOT_WRITTEN} ${refusal.message}`;
      warnings.push(`${label}: ${line}`);
      warningDetails.push(...modelWarningDetails(label, leftOutDetail(line, refusal)));
    };
    let georef = hasGeorefEdits(model.georefMutations) ? model.georefMutations : undefined;
    if (georef && targetSchema === 'IFC2X3') {
      leaveOutGeoref(georefRefusal('georefIfc2x3'));
      georef = undefined;
    }
    const sourceSchema = (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
    // Export in the SOURCE schema so the merge loop does the conversion to the
    // target schema per entity. An IFC2X3 source cannot hold georeference edits,
    // so with edits it converts here instead, as single-model export and section
    // cropping do.
    const bake = (schema: IfcSchemaVersion, georefMutations?: typeof georef) => new StepExporter(model.dataStore, model.mutationView).export({
      schema,
      applyMutations: true,
      includeGeometry: true,
      includeQuantities: true,
      georefMutations,
      // A kept set GlobalId would unify onto another model's set (#12616, #12648).
      freshEditedSetGlobalIds: models.length > 1,
      keepQuantityNumbers: true,
      countSchema: targetSchema,
      onWarnings: () => {},
    });
    let exported: ReturnType<typeof bake> | null = null;
    if (georef) {
      try { exported = bake(sourceSchema === 'IFC2X3' ? targetSchema : sourceSchema, georef); } catch (error) {
        if (!isGeorefRefusal(error)) throw error;
        leaveOutGeoref(error);
      }
    }
    if (!exported && !viewHasMutations(model.mutationView)) {
      baked.push(model);
      continue;
    }
    const result = exported ?? bake(sourceSchema);
    // The merge reads the baked text, so only the bake can name an edit that is missing from it, or that took other
    // records with it (#15019, #14870). A converting bake (IFC2X3 with georeference edits) names its conversion too.
    const reported = result.stats.warnings;
    const changed = result.stats.changedValues ?? [];
    changedValues.set(model.id, changed.map((change) => ({
      ...change, message: `${label}: ${change.message}`, detail: modelWarningDetails(label, changedValueDetails([change]))[0],
    })));
    const changedMessages = new Set(changed.map(({ message }) => message));
    for (const warning of reported) if (!changedMessages.has(warning)) warnings.push(`${label}: ${warning}`);
    for (const detail of modelWarningDetails(label, result.stats.warningDetails?.filter(({ message }) => !changedMessages.has(message)))) warningDetails.push(detail);
    parser = parser ?? new IfcParser();
    // slice() yields an exact-length ArrayBuffer-backed copy for the parser.
    const reparsed = await parser.parseColumnar(result.content.slice().buffer, {
      disableWorkerScan: true,
    });
    baked.push({
      id: model.id,
      name: model.name,
      dataStore: reparsed,
      // Keep the caller's explicit unit scale (else the original store's) so
      // unit-aware federation is unaffected by the bake round-trip.
      lengthUnitScale: model.lengthUnitScale ?? model.dataStore.lengthUnitScale,
    });
  }
  return { models: baked, warnings, warningDetails, changedValues };
}
