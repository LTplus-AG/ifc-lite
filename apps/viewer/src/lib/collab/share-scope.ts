/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the Share dialog puts into a room (#4444).
 *
 * With several models loaded the dialog used to seed the ACTIVE model and
 * say nothing: the workspace on screen was a federation, the room was one
 * file. The scope is now explicit — `'active'` shares the active model only,
 * `'all'` shares every loaded model, each in its own room slot — and this
 * module turns that choice into the per-model seed list `startCollab`
 * consumes, reading each model's OWN store and meshes off its record rather
 * than the top-level active-model handles.
 */

import type { FederatedModel } from '@/store/types';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { createRoomSpatialContext } from './room-spatial-context';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import { IfcParser } from '@ifc-lite/parser';
import { prepareAppearanceSerialization } from '@/lib/appearance/serialization';
import { assertBoundInPlace, bindStoredModels, readStoredModels, withStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { mapStepSchema } from '@/lib/export/artifact-naming';
import { packagePortableIfcAsync } from '@/lib/export/portable-ifc';
import type { CollabSeedInput, CollabSeedModel } from './owner-seed';
import { collabNotice } from './collab-notices';

const MAX_PORTABLE_STEP_SOURCE_BYTES = 96 * 1024 * 1024;

function assertPortableSourceSize(bytes: { byteLength: number }): void {
  if (bytes.byteLength > MAX_PORTABLE_STEP_SOURCE_BYTES) {
    throw new Error(collabNotice.sourceTooLarge());
  }
}

export type ShareScope = 'active' | 'all';

/** The dialog offers a choice only when there is one to make. */
export function shareScopeIsChoice(models: ReadonlyMap<string, FederatedModel>): boolean {
  return models.size > 1;
}

/**
 * The models a share of `scope` covers, in the order the room will slot
 * them: the active model first, then the rest in load order. Models with no
 * parsed store (a GLB, a point cloud, a load still in flight) have nothing to
 * seed and are left out.
 */
export function modelsInShareScope(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  scope: ShareScope,
): FederatedModel[] {
  const active = activeModelId ? models.get(activeModelId) : undefined;
  if (scope === 'active') {
    const only = active ?? models.values().next().value;
    return only ? [only] : [];
  }
  const rest = Array.from(models.values()).filter((m) => m !== active);
  return active ? [active, ...rest] : rest;
}

/**
 * Can this model go into a room slot? A slot is seeded one of two ways, and a
 * model needs a store one of them can read: `seedFromStep` reads STEP records,
 * `seedFromIfcx` re-parses an IFCX `source`. A point cloud or a load still in
 * flight has no store at all. A tabular store has one, but unless it is IFCX
 * its `source` holds its reader's own format (a `.3dm`), so neither path can
 * carry it. Both the seed and the dialog's seedable count ask here, so what
 * the dialog promises is what the seed delivers.
 */
export function isSeedableModel(model: Pick<FederatedModel, 'ifcDataStore' | 'schemaVersion'>): boolean {
  const store = model.ifcDataStore;
  if (!store) return false;
  return store.sourceKind !== 'tabular' || (model.schemaVersion ?? store.schemaVersion) === 'IFC5';
}

/**
 * A model the seed must drop although it HAS a store. Stricter than "not
 * seedable": a store-less model (GLB, point cloud, a load in flight) fails
 * `isSeedableModel` too, never had anything to share, and is not refused.
 */
const isRefusedModel = (m: FederatedModel): boolean => Boolean(m.ifcDataStore) && !isSeedableModel(m);

/**
 * The models in scope a share WILL carry: exactly what {@link buildShareSeed}
 * puts in the room, as one expression the dialog and the mint can both ask.
 *
 * Asking it twice is what went wrong: the dialog's notice was chosen from a
 * seedable count taken over scope `'all'` while the mint decided over the
 * SELECTED scope, so an `'active'` share of a `.3dm` beside a loaded IFC
 * promised a partial share and then created no room at all.
 */
export function seedableModelsInScope(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  scope: ShareScope,
): FederatedModel[] {
  return modelsInShareScope(models, activeModelId, scope).filter(isSeedableModel);
}

/**
 * The models in scope that this share will NOT carry, by name, and only the
 * ones whose exclusion is worth saying out loud: a model that HAS a store the
 * seed cannot read.
 *
 * A model with no store at all is deliberately not named. A GLB, a point
 * cloud and a load still in flight have nothing to put in a room and never
 * did; those workspaces have always minted a room and the dialog has always
 * said nothing, and the `.3dm` work is no reason to change that. What is new
 * is a model that looks shareable — it is loaded, it has entities, it is in
 * the hierarchy — and is still dropped, which is the case that was silent.
 *
 * Named for the Share dialog's notice, so it reads as the counterpart of the
 * Export dialog's "left out of the merged file" line.
 */
export function unshareableModelsInScope(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  scope: ShareScope,
): string[] {
  return modelsInShareScope(models, activeModelId, scope)
    .filter(isRefusedModel)
    .map((m) => m.name);
}

/**
 * Is EVERY model in scope one the seed must refuse? Then the share has
 * nothing to put in a room and nothing that was ever going to go in one, so
 * the mint is declined and the dialog says so.
 *
 * The one place that rule lives. The Share dialog's sentence, the scope
 * field's caption and `useShareRoomCreation`'s mint guard all ask here, so a
 * line the owner reads cannot disagree with what the button does.
 *
 * Note what it is NOT: "nothing is seedable". A GLB or a point cloud has no
 * store and never seeded anything, and those workspaces mint an empty owner
 * room (#4444, and `buildShareSeed`'s always-a-seed invariant). Loading a
 * `.3dm` beside one is no reason to take that session away — it is named in
 * the dialog instead.
 */
export function shareRefusesEveryModel(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  scope: ShareScope,
): boolean {
  const inScope = modelsInShareScope(models, activeModelId, scope);
  return inScope.length > 0 && inScope.every(isRefusedModel);
}

/**
 * Build the seed `startCollab` consumes. ALWAYS a seed, even an empty one:
 * `startCollab` tells an owner from a recipient by the presence of `seed`,
 * so an owner with nothing seedable (the only model still loading, a GLB or
 * point-cloud workspace, the last model removed mid-mint) must still take
 * the owner path — an empty scope settles 'ready' and every room-model
 * resolver fails closed — rather than reconstruct its own empty room as a
 * ghost 'Shared model' and count itself a joiner of it.
 */
export function buildShareSeed(
  models: ReadonlyMap<string, FederatedModel>,
  activeModelId: string | null,
  scope: ShareScope,
  georefMutations?: ReadonlyMap<string, GeorefMutationDataLike>,
): CollabSeedInput {
  const seedModels: CollabSeedModel[] = [];
  for (const m of seedableModelsInScope(models, activeModelId, scope)) {
    // `isSeedableModel` already refused a store-less model; this narrows it.
    const store = m.ifcDataStore!;
    const isIfcx = (m.schemaVersion ?? store.schemaVersion) === 'IFC5';
    seedModels.push({
      modelId: m.id,
      name: m.name,
      store,
      isIfcx,
      // Legacy STEP seeds the meshes the viewer already tessellated; an IFCX
      // model re-parses its own bytes at seed time (see owner-seed.ts).
      meshes: isIfcx ? null : (m.geometryResult?.meshes ?? null),
      idOffset: m.idOffset,
      schemaVersion: m.schemaVersion,
      fileName: m.name,
      sourceFingerprint: m.sourceFingerprint,
      spatialContext: createRoomSpatialContext(store, m.geometryResult?.coordinateInfo, georefMutations?.get(m.id)),
    });
  }
  return { models: seedModels };
}

/**
 * Build a room seed from the effective authored model. STEP mutations live in
 * an overlay until export; sharing that base store would omit newly created
 * IfcAnnotation roots and every representation row they own. Materialize and
 * reparse changed models once, then let the existing seed path use that
 * self-consistent store/id space for both entity paths and meshes.
 *
 * A model reopened from its stored copy has no flat mesh in memory, so they
 * are read back here. Throws a `ModelShapesUnreadableError`, whose message is
 * for the user, rather than share such a model without some of its shapes.
 */
export async function prepareShareSeed(
  models: ReadonlyMap<string, FederatedModel>,
  mutationViews: ReadonlyMap<string, MutablePropertyView>,
  activeModelId: string | null,
  scope: ShareScope,
  georefMutations?: ReadonlyMap<string, GeorefMutationDataLike>,
): Promise<CollabSeedInput> {
  const seed = buildShareSeed(models, activeModelId, scope, georefMutations);
  const bound = bindStoredModels(seed.models.filter((item) => !item.isIfcx).map((item) => item.modelId));
  const stored = bound && await readStoredModels(bound);
  for (const item of seed.models) {
    if (item.isIfcx) continue;
    const view = mutationViews.get(item.modelId);
    if (view && view.getModifiedEntityCount() > 0) {
      const { StepExporter } = await import('@/lib/export/step-export-runtime');
      const serialized = prepareAppearanceSerialization(item.modelId, item.store, view);
      const result = await new StepExporter(item.store, serialized.view).exportAsync({
        schema: mapStepSchema(item.schemaVersion ?? item.store.schemaVersion),
        includeGeometry: true,
        applyMutations: true,
        visibleOnly: false,
        application: 'ifc-lite',
        onWarnings: () => {},
      });
      const bytes = result.content.slice();
      const liveStore = item.store;
      item.store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
      item.liveStore = liveStore;
      // @raw-entity-enumeration-ok item.store was reparsed from the effective exported STEP bytes immediately above
      if ((item.store.entityIndex.byType.get('IFCANNOTATION')?.length ?? 0) > 0) {
        assertPortableSourceSize(bytes);
        const artifact = await packagePortableIfcAsync(item.modelId, bytes, serialized.resources);
        item.portableStepSource = typeof artifact.content === 'string'
          ? new TextEncoder().encode(artifact.content)
          : artifact.content;
        item.portableStepSourceFormat = artifact.ext === 'ifczip' ? 'ifczip' : 'step';
      }
      continue;
    }
    // Preserve native symbolic rows for an unchanged IFC that already carries
    // annotations. Ordinary models keep the lighter root-only room snapshot.
    // @raw-entity-enumeration-ok no mutation view exists on this branch; item.store is the unchanged source snapshot
    if ((item.store.entityIndex.byType.get('IFCANNOTATION')?.length ?? 0) > 0) {
      assertPortableSourceSize(item.store.source);
      const serialized = prepareAppearanceSerialization(item.modelId, item.store, undefined);
      const artifact = await packagePortableIfcAsync(
        item.modelId, item.store.source.materialize().slice(), serialized.resources,
      );
      item.portableStepSource = typeof artifact.content === 'string'
        ? new TextEncoder().encode(artifact.content)
        : artifact.content;
      item.portableStepSourceFormat = artifact.ext === 'ifczip' ? 'ifczip' : 'step';
    }
  }
  if (bound && stored) {
    assertBoundInPlace(bound);
    for (const item of seed.models) {
      const geometry = bound.has(item.modelId) ? models.get(item.modelId)?.geometryResult : undefined;
      if (geometry) item.meshes = withStoredFlatMeshes(geometry, stored, item.modelId).meshes;
    }
  }
  return seed;
}
