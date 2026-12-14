/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel's controls as operations (#13356). They price the loaded
 * models the way the panel does (shares, bundled KBOB edition, lexical
 * matches, what-if overrides) and work with the panel closed.
 */

import type { JSONSchemaType } from 'ajv';
import { applyOverrides, calculate, matchMaterials, type IndicatorKey, type LcaResult } from '@ifc-lite/lca';
import { useViewerStore, type ViewerState } from '@/store';
import { collectShares, lcaModelInputs } from '@/lib/lca/collect-shares';
import { loadBundledDataset } from '@/lib/lca/dataset';
import { impactColours, LCA_OVERLAY_LAYER_ID, lcaOverlayLayer } from '@/lib/lca/impact-colours';
import { issueCounts, PANEL_INDICATORS } from '@/lib/lca/labels';
import { viewerOperation, emptySchema, type ViewerOperationContext } from './contract';
import { metadata, checkpoint } from './analytics-common';
import { invalidInput, stale, unavailable } from './refusals';

type Indicator = (typeof PANEL_INDICATORS)[number];

/** What matching reads: a change to any of these while it runs makes it stale. */
const inputsOf = (s: ViewerState) => [s.models, s.ifcDataStore, s.mutationViews, s.mutationVersion] as const;

/** Shares and their KBOB matches. Overrides, indicator and colours do not change them. */
async function match(c: ViewerOperationContext) {
  const before = useViewerStore.getState();
  const inputs = lcaModelInputs(before);
  if (!inputs.length) throw unavailable('No model is loaded to assess.');
  const shares = collectShares(inputs, before.mutationVersion);
  const dataset = await loadBundledDataset();
  const { assignments } = await matchMaterials(shares, dataset, { signal: c.signal });
  checkpoint(c);
  if (inputsOf(useViewerStore.getState()).some((value, i) => value !== inputsOf(before)[i])) throw stale('The models changed during the assessment.');
  return { dataset, shares, assignments };
}
type Matched = Awaited<ReturnType<typeof match>>;

/** The calculation with the overrides in the store now. */
const priced = ({ dataset, shares, assignments }: Matched) =>
  calculate(shares, dataset, applyOverrides(assignments, useViewerStore.getState().lcaOverrides.present));

/** Publish or remove the impact-colour layer to match `lcaColoursShown`. */
function syncColours(result: LcaResult) {
  const s = useViewerStore.getState();
  if (s.lcaColoursShown) s.registerOverlayLayer(lcaOverlayLayer(impactColours(result, s.lcaIndicator).colours));
  else s.removeOverlayLayer(LCA_OVERLAY_LAYER_ID);
}

function summary(matched: Matched, result = priced(matched)) {
  const s = useViewerStore.getState();
  const total = (key: IndicatorKey) => result.totals[key].total;
  return {
    dataset: { source: matched.dataset.source, version: result.datasetVersion },
    indicator: s.lcaIndicator,
    coloursShown: s.lcaColoursShown,
    overrides: s.lcaOverrides.present.map((o) => ({ materialName: o.materialName, code: o.code, quantityFactor: o.quantityFactor ?? 1 })),
    canUndo: s.lcaOverrides.past.length > 0,
    canRedo: s.lcaOverrides.future.length > 0,
    totals: { gwp: total('gwp'), ubp21: total('ubp21'), pe: total('pe') },
    incompleteRows: result.incompleteRows,
    gaps: Object.fromEntries(issueCounts(result)),
    materials: result.byMaterial.map((m) => ({
      materialName: m.materialName, code: m.code, elements: m.elementIds.length, quantity: m.quantity,
      impact: m.impacts[s.lcaIndicator].total, issueCount: m.issueCount,
    })),
  };
}

const output = {
  type: 'object',
  properties: {
    dataset: { type: 'object' }, indicator: { type: 'string' }, coloursShown: { type: 'boolean' }, overrides: { type: 'array' },
    canUndo: { type: 'boolean' }, canRedo: { type: 'boolean' }, totals: { type: 'object' }, incompleteRows: { type: 'integer' },
    gaps: { type: 'object' }, materials: { type: 'array' },
  },
  required: ['dataset', 'indicator', 'coloursShown', 'overrides', 'canUndo', 'canRedo', 'totals', 'incompleteRows', 'gaps', 'materials'],
  additionalProperties: false,
};
const lca = (id: string, description: string, effects: Parameters<typeof metadata>[3]) => metadata(id, 'lca', description, effects, output);

/** Match first, so a refusal changes nothing; then write and bring the colour layer up to date in one commit. */
async function write(c: ViewerOperationContext, change: () => void, matched?: Matched) {
  const m = matched ?? await match(c);
  checkpoint(c);
  const result = c.commit(() => { change(); const now = priced(m); syncColours(now); return now; });
  return summary(m, result);
}

export const analyticsLcaOperations = [
  viewerOperation(lca('lca.assess', 'Price the loaded models against the bundled KBOB edition with the current what-if overrides: edition, indicator, totals, per-material impacts and uncalculated shares by reason.', ['read']),
    emptySchema, async (_, c) => summary(await match(c))),

  viewerOperation<{ indicator: Indicator }>(lca('lca.setIndicator', 'Choose the indicator the panel totals and colours by: GWP, UBP or primary energy.', ['configuration']), {
    type: 'object', properties: { indicator: { type: 'string', enum: [...PANEL_INDICATORS] } }, required: ['indicator'], additionalProperties: false,
  } satisfies JSONSchemaType<{ indicator: Indicator }>, (i, c) => write(c, () => useViewerStore.getState().setLcaIndicator(i.indicator))),

  viewerOperation<{ materialName: string; code: string; quantityFactor: number }>(lca('lca.setOverride', 'Price an assessed material as another KBOB entry, scaled by a quantity factor (1 keeps the quantity). One undo step.', ['configuration']), {
    type: 'object',
    properties: { materialName: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' }, code: { type: 'string', minLength: 1, maxLength: 50 }, quantityFactor: { type: 'number', minimum: 0, maximum: 1e6 } },
    required: ['materialName', 'code', 'quantityFactor'], additionalProperties: false,
  } satisfies JSONSchemaType<{ materialName: string; code: string; quantityFactor: number }>, async (i, c) => {
    const matched = await match(c);
    if (!matched.dataset.materials.some((m) => m.code === i.code)) throw invalidInput('unknown-target', `No KBOB entry has code '${i.code}'.`);
    const materialName = i.materialName.trim();
    if (!matched.shares.some((share) => share.materialName?.trim() === materialName)) throw invalidInput('unknown-target', `No assessed material is named '${materialName}'.`);
    return write(c, () => useViewerStore.getState().setLcaOverride({ materialName, code: i.code, quantityFactor: i.quantityFactor }), matched);
  }),

  viewerOperation<{ action: 'undo' | 'redo' | 'clear' }>(lca('lca.history', 'Undo or redo one what-if step, or clear every override as one undoable step.', ['configuration']), {
    type: 'object', properties: { action: { type: 'string', enum: ['undo', 'redo', 'clear'] } }, required: ['action'], additionalProperties: false,
  } satisfies JSONSchemaType<{ action: 'undo' | 'redo' | 'clear' }>, async (i, c) => {
    const matched = await match(c);
    // Checked after the match, so an undo meanwhile cannot turn this into a step that does nothing.
    const { past, present, future } = useViewerStore.getState().lcaOverrides;
    if (!(i.action === 'undo' ? past : i.action === 'redo' ? future : present).length) {
      throw unavailable(i.action === 'clear' ? 'There are no what-if overrides to clear.' : `There is nothing to ${i.action}.`);
    }
    return write(c, () => {
      const s = useViewerStore.getState();
      if (i.action === 'undo') s.undoLcaOverride(); else if (i.action === 'redo') s.redoLcaOverride(); else s.clearLcaOverrides();
    }, matched);
  }),

  viewerOperation<{ shown: boolean }>(lca('lca.setColours', 'Colour elements by their impact on the current indicator, or remove the colours. Uncalculated elements are grey. Works with the panel closed: the colours are those of this call\'s assessment until the next lca write, while the open panel keeps them current.', ['configuration', 'view']), {
    type: 'object', properties: { shown: { type: 'boolean' } }, required: ['shown'], additionalProperties: false,
  } satisfies JSONSchemaType<{ shown: boolean }>, (i, c) => write(c, () => useViewerStore.getState().setLcaColoursShown(i.shown))),
];
