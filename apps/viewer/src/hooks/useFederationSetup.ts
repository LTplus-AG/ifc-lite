/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Save and reopen a portable federation setup (issue #3930).
 *
 * Thin glue between the pure logic in `lib/federation/federationSetupFile.ts`
 * and the live viewer store / canonical load path (`useIfcFederation.addModel`,
 * `realignFederation`). See that module's header for what the saved file
 * references versus embeds, and how alignment is replayed rather than baked in.
 */

import { trackExportCompleted } from '@/lib/analytics';
import { useCallback } from 'react';
import { useViewerStore, type ViewerState } from '../store/index.js';
import { useIfc } from './useIfc.js';
import { findReferenceSpatialModel } from './ingest/federationAlign.js';
import {
  buildFederationSetupFile,
  serializeFederationSetupFile,
  matchFederationSetupSlots,
  summarizeFederationSetupMatches,
  type FederationSetupFile,
  type FederationSetupSlotMatch,
} from '../lib/federation/federationSetupFile.js';
import { featureFailure, featureRefusal } from '../lib/feature-refusals.js';
import type { FailedResult } from '../lib/refusal.js';
import type { Refusal } from '../lib/refusal.js';
import { downloadFile, sanitizeFilename } from '../lib/export/download.js';

/** Result of applying a federation setup — always distinguishes full vs. partial vs. failed restore. */
export interface FederationSetupApplyResult {
  outcome: 'restored' | 'partial' | 'failed';
  /** Models actually (re-)loaded, in the order they were loaded. */
  restoredCount: number;
  totalSlots: number;
  /** Slots for which no local file could be found. */
  missingSlots: string[];
  /** Slots matched only by filename, with different size/content than saved. */
  mismatchedSlots: string[];
  /** True when the saved anchor's model was restored and re-alignment ran. */
  anchorRestored: boolean;
  /** True when the setup had a saved anchor but that model could not be restored. */
  anchorMissing: boolean;
  /** Slots that carried tags but had no local file, so their tags stayed unassigned (#4215). */
  taggedSlotsMissing: string[];
  /** Slots whose file was found but did not load, with the loader's reason (e.g. a refused capture). */
  failedSlots: Array<{ name: string } & Refusal>;
}

/** Store values captured when Save is requested, including the alignment inputs. */
export type FederationSetupSnapshot = Pick<ViewerState,
  'models' | 'anchorModelIdOverride' | 'georefMutations' | 'modelTags' | 'modelTagAssignments'
>;

export function useFederationSetup() {
  const { addModel, realignFederation } = useIfc();
  const setAnchorModelIdOverride = useViewerStore((s) => s.setAnchorModelIdOverride);

  /** Build and download the current federation as a portable setup file. Read-only — never mutates the store. */
  const exportFederationSetup = useCallback(async (state: FederationSetupSnapshot): Promise<{ ok: true } | FailedResult> => {
    const models = Array.from(state.models.values()); // Map insertion order = load order.
    if (models.length === 0) {
      return featureFailure('setup.nothing');
    }
    const reference = findReferenceSpatialModel(state);
    const anchorModelId = reference?.modelId ?? state.anchorModelIdOverride ?? null;

    const setup = await buildFederationSetupFile(models, anchorModelId, state);
    const json = serializeFederationSetupFile(setup);
    const stem = models.length === 1
      ? sanitizeFilename(models[0].name, { fallback: 'federation' })
      : `federation-setup-${models.length}-models`;
    downloadFile(json, `${sanitizeFilename(stem, { fallback: 'federation' })}.federation.json`, 'application/json;charset=utf-8;');
    trackExportCompleted({ format: 'json', surface: 'federation_panel' });
    return { ok: true };
  }, []);

  /** Match saved slots to freshly-picked local files, without applying anything yet (for the review step). */
  const matchFederationSetup = useCallback(
    (setup: FederationSetupFile, files: readonly File[]): Promise<FederationSetupSlotMatch[]> =>
      matchFederationSetupSlots(setup, files),
    [],
  );

  /**
   * Load every resolvable (matched or name-only) slot through the ONE canonical
   * load path (`addModel` -> `loadFile`), in saved order, then restore the
   * anchor and re-run alignment. Never silently drops a slot: the return value
   * always states exactly how many restored, which were missing, and whether
   * the anchor could be restored.
   */
  const applyFederationSetup = useCallback(
    async (setup: FederationSetupFile, matches: readonly FederationSetupSlotMatch[]): Promise<FederationSetupApplyResult> => {
      const summary = summarizeFederationSetupMatches(matches);
      const loadable = matches.filter((m) => m.file !== null);

      let restoredCount = 0;
      let restoredAnchorModelId: string | null = null;
      const hadAnchorSlot = matches.some((m) => m.slot.anchor);
      // Tags are applied after the loads, and only for the slots that came
      // back: the vocabulary is persisted per browser, and a reopen that
      // restored nothing must not leave the file's tags behind in it (#4215).
      const restoredTagged: Array<{ modelId: string; tagIds: readonly string[] }> = [];
      const failedSlots: FederationSetupApplyResult['failedSlots'] = [];

      // Sequential, in saved order — mirrors loadFilesSequentially (the WASM
      // parser isn't thread-safe) and preserves the saved federation's
      // relative model order even when some slots are missing.
      for (const match of loadable) {
        if (!match.file) continue;
        // This slot's own failure reason: the store's `error` may already belong to another load.
        const failures: string[] = [];
        const modelId = await addModel(match.file, {
          name: match.slot.name,
          visible: match.slot.visible,
          collapsed: match.slot.collapsed,
          gaussianPlacement: match.slot.gaussianPlacement,
          gaussianUpAxis: match.slot.gaussianUpAxis,
          onError: (message) => { failures.push(message); },
        });
        if (!modelId) {
          const reason = failures.at(-1);
          failedSlots.push({ name: match.slot.name, ...(reason === undefined ? featureRefusal('setup.notLoaded') : { reason }) });
        }
        if (modelId) {
          restoredCount += 1;
          if (match.slot.anchor) restoredAnchorModelId = modelId;
          // After `addModel` returns: the runtime id is fresh, the tags are not (#4215).
          if (match.slot.tagIds.length > 0) restoredTagged.push({ modelId, tagIds: match.slot.tagIds });
        }
      }

      if (restoredTagged.length > 0) {
        // Definitions the restored slots reference, by id, so the assignments
        // resolve. A live tag already under an id wins; a live tag that already
        // carries a saved tag's NAME under another id absorbs it, and the
        // slot's ids are mapped through `remap` so no assignment is dropped
        // for a spelling both machines typed.
        const { upsertModelTagDefinitions, assignModelTags } = useViewerStore.getState();
        const referenced = new Set(restoredTagged.flatMap((r) => r.tagIds));
        const remap = upsertModelTagDefinitions(setup.tags.filter((t) => referenced.has(t.id)));
        for (const { modelId, tagIds } of restoredTagged) assignModelTags([modelId], tagIds.map((id) => remap.get(id) ?? id));
      }

      let anchorRestored = false;
      if (restoredAnchorModelId) {
        setAnchorModelIdOverride(restoredAnchorModelId);
        anchorRestored = await realignFederation(restoredAnchorModelId);
      }

      const outcome: FederationSetupApplyResult['outcome'] =
        restoredCount === 0 ? 'failed' : restoredCount === matches.length ? 'restored' : 'partial';

      return {
        outcome,
        restoredCount,
        totalSlots: matches.length,
        missingSlots: summary.missing.map((m) => m.slot.name),
        mismatchedSlots: summary.mismatched.map((m) => m.slot.name),
        anchorRestored,
        anchorMissing: hadAnchorSlot && !anchorRestored,
        taggedSlotsMissing: summary.missing.filter((m) => m.slot.tagIds.length > 0).map((m) => m.slot.name),
        failedSlots,
      };
    },
    [addModel, realignFederation, setAnchorModelIdOverride],
  );

  return { exportFederationSetup, matchFederationSetup, applyFederationSetup };
}
