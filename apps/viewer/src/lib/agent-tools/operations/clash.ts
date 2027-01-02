/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { JSONSchemaType } from 'ajv';
import { assertParsedEntities, getModelNotEvaluated } from '@ifc-lite/parser';
import type { ClashRule } from '@ifc-lite/sdk';
import { operation } from './contract';
import { invalidInput, stale, unavailable } from './refusals';

interface ClashInput {
  rules: Array<{ id: string; name: string; a: string; b: string; mode: 'hard' | 'clearance'; tolerance: number; clearance: number }>;
}
const schema: JSONSchemaType<ClashInput> = {
  type: 'object', properties: { rules: { type: 'array', minItems: 1, maxItems: 100, items: {
    type: 'object', properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 }, name: { type: 'string', minLength: 1, maxLength: 200 },
      a: { type: 'string', minLength: 1, maxLength: 500 }, b: { type: 'string', minLength: 1, maxLength: 500 },
      mode: { type: 'string', enum: ['hard', 'clearance'] }, tolerance: { type: 'number', minimum: 0, maximum: 10 },
      clearance: { type: 'number', minimum: 0, maximum: 10 },
    }, required: ['id', 'name', 'a', 'b', 'mode', 'tolerance', 'clearance'], additionalProperties: false,
  } } }, required: ['rules'], additionalProperties: false,
};
const changedDuringRun = () => stale('Geometry or placement changed during clash analysis. Discarded result.');
export const clashOperations = [operation<ClashInput>({
  id: 'clash.analyze', owner: 'clash', description: 'Run parameterized clash rules against live native geometry of the selected model. Uses the panel geometry collector (including instanced occurrences and exclusions) and SDK engine. Selectors are IFC type globs. Returns an analysis result without replacing the panel report or its visibility. Background execution supports cancellation.',
  effects: ['read'], capability: 'read', implementation: 'sdk',
}, schema, async (input, c) => {
  const [{ gatherClashElements }, { federationIsCurrent }, { jobPlacementIsCurrent }, { useViewerStore }, { atOneStoreyHeight, ClashRunInterruptedError }] = await Promise.all([
    import('@/lib/clash/gather-elements'), import('@/lib/federation/federation-identity'),
    import('@/lib/model-placement/placement-snapshot'), import('@/store'),
    import('@/lib/clash/one-storey-height'),
  ]);
  c.checkpoint?.();
  const rules: ClashRule[] = input.rules;
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw invalidInput('invalid-value', 'Clash rule IDs must be unique.');
  if (c.model.store) assertParsedEntities(c.model.store, 'check');
  const { withReleasedExportGeometry } = await import('@/utils/instancedExport');
  const { gathered, result } = await atOneStoreyHeight(c.signal ?? new AbortController().signal, async (signal) => {
    // Released CPU geometry (#10264) is read back first; resident geometry is unchanged.
    const begun = useViewerStore.getState();
    const gathered = await withReleasedExportGeometry((context) => gatherClashElements(new Set([c.model.id]), context, begun, signal), [c.model.id],
      undefined, { stored: 'skip', once: true }); // the collector reads a reopened model's stored shapes itself (#14760)
    if (!gathered.elements.length) throw unavailable('No native mesh geometry is loaded for this model.');
    const result = await c.model.bim.clash.run(gathered.elements, rules, { signal, exclusions: gathered.exclusions, onProgress: progress => c.progress?.({ phase: progress.phase, done: progress.done, total: progress.total }) });
    return { gathered, result };
  }, c.model.id).catch((error: unknown) => {
    if (!(error instanceof ClashRunInterruptedError)) throw error;
    throw error.why === 'modelsChanged' ? changedDuringRun()
      : unavailable('The storeys kept moving during clash analysis, so there is no result. Run it again when they stand still.');
  });
  c.checkpoint?.();
  const state = useViewerStore.getState();
  if (!federationIsCurrent(gathered.federationIdentity, state.models) || !jobPlacementIsCurrent(gathered.federationIdentity, state)) {
    throw changedDuringRun();
  }
  const notEvaluated = c.model.store ? getModelNotEvaluated(c.model.store) : [];
  const finalResult = notEvaluated.length > 0 ? { ...result, notEvaluated } : result;
  return { result: finalResult, groups: c.model.bim.clash.group(finalResult), model_id: c.model.id };
})];
