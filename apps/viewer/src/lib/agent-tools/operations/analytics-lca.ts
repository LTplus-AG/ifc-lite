/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's controls as operations (#13356). They price the loaded
 * models the way the panel does (shares, pinned KBOB edition, lexical
 * matches, what-if overrides) and work with the panel closed.
 */

import type { JSONSchemaType } from 'ajv';
import { shallow } from 'zustand/shallow';
import { applyOverrides, calculate, matchMaterials, type IndicatorKey, type LcaResult } from '@ifc-lite/lca';
import { useViewerStore, type ViewerState } from '@/store';
import { collectShares, lcaModelInputs } from '@/lib/lca/collect-shares';
import { loadLcaDataset } from '@/lib/lca/dataset';
import { readStoredLooks, storedLooks } from '@/lib/geometry-backing/stored-looks';
import { drawnGeometry } from '@/lib/object-count';
import { impactColours, LCA_OVERLAY_LAYER_ID, lcaOverlayLayer, opaqueDrawnIds } from '@/lib/lca/impact-colours';
import { assumedEqualShares, issueCounts, PANEL_INDICATORS } from '@/lib/lca/labels';
import { viewerOperation, emptySchema, type ViewerOperationContext } from './contract';
import { metadata, checkpoint } from './analytics-common';
import { invalidInput, stale, unavailable } from './refusals';

type Indicator = (typeof PANEL_INDICATORS)[number];

/**
 * What matching reads, field by field: a change to any of these while it runs
 * makes it stale. Visibility, collapse and rename replace the models Map but
 * change none of them (as in the panel's `useLcaAssessment`).
 */
const inputsOf = (s: ViewerState, models = lcaModelInputs(s)): unknown[] => [s.mutationVersion, ...models.flatMap((m) => [m.modelId, m.store, m.idOffset, m.view])];

/** Shares and their KBOB matches. Overrides, indicator and colours do not change them. */
async function match(c: ViewerOperationContext) {
  const before = useViewerStore.getState();
  const inputs = lcaModelInputs(before);
  if (!inputs.length) throw unavailable('No model is loaded to assess.');
  const shares = collectShares(inputs, before.mutationVersion);
  const dataset = await loadLcaDataset(c.signal);
  const { assignments } = await matchMaterials(shares, dataset, { signal: c.signal });
  const matched = { dataset, shares, assignments, inputs: inputsOf(before, inputs) };
  checkpoint(c);
  assertCurrent(matched);
  return matched;
}
type Matched = Awaited<ReturnType<typeof match>>;

function assertCurrent({ inputs }: { inputs: unknown[] }) {
  if (!shallow(inputsOf(useViewerStore.getState()), inputs)) throw stale('The models changed during the assessment.');
}

/** The calculation with the overrides in the store now. */
const priced = ({ dataset, shares, assignments }: Matched) =>
  calculate(shares, dataset, applyOverrides(assignments, useViewerStore.getState().lcaOverrides.present));

const drawnOpaque = (s: ViewerState) => s.geometryStreamingActive ? [] : opaqueDrawnIds(drawnGeometry(s.models, s.geometryResult), storedLooks().of(s.models));

/** Publish or remove the impact-colour layer to match `lcaColoursShown`. */
function syncColours(result: LcaResult) {
  const s = useViewerStore.getState();
  if (s.lcaColoursShown) s.registerOverlayLayer(lcaOverlayLayer(impactColours(result, s.lcaIndicator, drawnOpaque(s)).colours));
  else s.removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
}

/** A fixed-size state: the per-material and override lists grow with the model, so only `lca.assess` returns them. */
function state(matched: Matched, result: LcaResult) {
  const s = useViewerStore.getState();
  const total = (key: IndicatorKey) => result.totals[key].total;
  return {
    dataset: { source: matched.dataset.source, version: result.datasetVersion },
    indicator: s.lcaIndicator,
    coloursShown: s.lcaColoursShown,
    overrideCount: s.lcaOverrides.present.length,
    canUndo: s.lcaOverrides.past.length > 0,
    canRedo: s.lcaOverrides.future.length > 0,
    totals: { gwp: total('gwp'), ubp21: total('ubp21'), pe: total('pe') },
    assumedEqualShares: assumedEqualShares(result),
    incompleteRows: result.incompleteRows,
    gaps: Object.fromEntries(issueCounts(result)),
  };
}

function summary(matched: Matched) {
  const result = priced(matched);
  const s = useViewerStore.getState();
  return {
    ...state(matched, result),
    overrides: s.lcaOverrides.present.map((o) => ({ materialName: o.materialName, code: o.code, quantityFactor: o.quantityFactor ?? 1 })),
    materials: result.byMaterial.map((m) => ({
      materialName: m.materialName, code: m.code, elements: m.elementIds.length, quantity: m.quantity,
      impact: m.impacts[s.lcaIndicator].total, issueCount: m.issueCount,
    })),
  };
}

const stateProperties = {
  dataset: { type: 'object' }, indicator: { type: 'string' }, coloursShown: { type: 'boolean' }, overrideCount: { type: 'integer' },
  assumedEqualShares: { type: 'integer' },
  canUndo: { type: 'boolean' }, canRedo: { type: 'boolean' }, totals: { type: 'object' }, incompleteRows: { type: 'integer' }, gaps: { type: 'object' },
};
const outputOf = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const writeOutput = outputOf(stateProperties);
const lca = (id: string, description: string, effects: Parameters<typeof metadata>[3], output = writeOutput) => metadata(id, 'lca', description, effects, output);

/** Learn which shapes of a reopened model may turn grey (#14770). Only the call that asks for the colours is refused without them. */
async function readLooks(c: ViewerOperationContext, required: boolean) {
  try { await readStoredLooks(c.signal); } catch (error) {
    c.signal?.throwIfAborted();
    if (required) throw unavailable(error instanceof Error ? error.message : String(error));
    console.warn('[lca] Elements outside the assessment keep their colour:', error);
  }
}

/**
 * Match first, so a refusal changes nothing; then write and bring the colour
 * layer up to date in one commit. The commit checks the models again, since a
 * teardown can run at the checkpoint after the match. Returns the bounded state;
 * `lca.assess` has the lists.
 */
async function write(c: ViewerOperationContext, change: () => void, matched?: Matched, colours?: boolean) {
  const m = matched ?? await match(c);
  if (colours ?? useViewerStore.getState().lcaColoursShown) await readLooks(c, colours === true);
  checkpoint(c);
  const result = c.commit(() => { assertCurrent(m); change(); const now = priced(m); syncColours(now); return now; });
  return state(m, result);
}

export const analyticsLcaOperations = [
  viewerOperation(lca('lca.assess', 'Price the loaded models against the pinned KBOB edition with the current what-if overrides: edition, indicator, totals, per-material impacts, uncalculated shares by reason and assumedEqualShares (calculated shares with assumed equal proportions).', ['read'], outputOf({ ...stateProperties, overrides: { type: 'array' }, materials: { type: 'array' } })),
    emptySchema, async (_, c) => summary(await match(c))),

  viewerOperation<{ indicator: Indicator }>(lca('lca.setIndicator', 'Choose the indicator the panel totals and colours by: GWP, UBP or primary energy.', ['configuration']), {
    type: 'object', properties: { indicator: { type: 'string', enum: [...PANEL_INDICATORS] } }, required: ['indicator'], additionalProperties: false,
  } satisfies JSONSchemaType<{ indicator: Indicator }>, ({ indicator }, c) => write(c, () => useViewerStore.getState().setLcaIndicator(indicator))),

  viewerOperation<{ materialName: string; code: string; quantityFactor: number }>(lca('lca.setOverride', 'Price an assessed material as another KBOB entry, scaled by a quantity factor (1 keeps the quantity). One undo step. Like every lca write, returns totals and counts; lca.assess lists the overrides and materials.', ['configuration']), {
    type: 'object',
    properties: { materialName: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' }, code: { type: 'string', minLength: 1, maxLength: 50 }, quantityFactor: { type: 'number', minimum: 0, maximum: 1e6 } },
    required: ['materialName', 'code', 'quantityFactor'], additionalProperties: false,
  } satisfies JSONSchemaType<{ materialName: string; code: string; quantityFactor: number }>, async ({ materialName: name, code, quantityFactor }, c) => {
    // The validated values, read before the match awaits: a caller that edits its input object meanwhile changes nothing.
    const materialName = name.trim();
    const matched = await match(c);
    if (!matched.dataset.materials.some((m) => m.code === code)) throw invalidInput('unknown-target', `No KBOB entry has code '${code}'.`);
    if (!matched.shares.some((share) => share.materialName?.trim() === materialName)) throw invalidInput('unknown-target', `No assessed material is named '${materialName}'.`);
    return write(c, () => useViewerStore.getState().setLcaOverride({ materialName, code, quantityFactor }), matched);
  }),

  viewerOperation<{ action: 'undo' | 'redo' | 'clear' }>(lca('lca.history', 'Undo or redo one what-if step, or clear every override as one undoable step.', ['configuration']), {
    type: 'object', properties: { action: { type: 'string', enum: ['undo', 'redo', 'clear'] } }, required: ['action'], additionalProperties: false,
  } satisfies JSONSchemaType<{ action: 'undo' | 'redo' | 'clear' }>, async ({ action }, c) => {
    const refuseEmpty = () => {
      const { past, present, future } = useViewerStore.getState().lcaOverrides;
      if (!(action === 'undo' ? past : action === 'redo' ? future : present).length) {
        throw unavailable(action === 'clear' ? 'There are no what-if overrides to clear.' : `There is nothing to ${action}.`);
      }
    };
    refuseEmpty();
    // Checked again in the commit, so an undo meanwhile cannot turn this into a step that does nothing.
    return write(c, () => {
      refuseEmpty();
      const s = useViewerStore.getState();
      if (action === 'undo') s.undoLcaOverride(); else if (action === 'redo') s.redoLcaOverride(); else s.clearLcaOverrides();
    });
  }),

  viewerOperation<{ shown: boolean }>(lca('lca.setColours', 'Colour elements by their impact on the current indicator, or remove the colours. Elements not fully calculated are orange, opaque elements outside the assessment light grey. Works with the panel closed: the colours are those of this call\'s assessment until the next lca write, while the open panel keeps them current.', ['configuration', 'view']), {
    type: 'object', properties: { shown: { type: 'boolean' } }, required: ['shown'], additionalProperties: false,
  } satisfies JSONSchemaType<{ shown: boolean }>, ({ shown }, c) => write(c, () => useViewerStore.getState().setLcaColoursShown(shown), undefined, shown)),
];
