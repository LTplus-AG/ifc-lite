/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore } from '@/store';
import { coordination, idSchema } from './coordination-common';
import type { MatchAttribute } from '@/lib/influx/config';
import { internal, invalidInput, stale, unavailable } from './refusals';
export const coordinationFinalControlOperations = [
  coordination<{ url: string; org: string; bucket: string; measurement: string; field: string; guidTag: string; matchAttribute?: MatchAttribute; unit: string; token: string; expected_config_json: string }>('influx.configure', 'Save the native bounded Influx connection selection through the same query validator and secret-exclusion rule as Connect. Token remains ephemeral and is never persisted or returned.', ['configuration'], {
    type: 'object', properties: { url: { type: 'string', maxLength: 10000 }, org: { type: 'string', maxLength: 1000 }, bucket: { type: 'string', maxLength: 1000 }, measurement: { type: 'string', maxLength: 1000 }, field: { type: 'string', maxLength: 1000 }, guidTag: { type: 'string', maxLength: 1000 }, matchAttribute: { type: 'string', enum: ['GlobalId', 'Name'], nullable: true }, unit: { type: 'string', maxLength: 1000 }, token: { type: 'string', maxLength: 10000 }, expected_config_json: { type: 'string', maxLength: 20000 } }, required: ['url', 'org', 'bucket', 'measurement', 'field', 'guidTag', 'unit', 'token', 'expected_config_json'], additionalProperties: false,
  }, async (i, c) => { const { readInfluxConfig, saveInfluxConfig, DEFAULT_INFLUX_CONFIG } = await import('@/lib/influx/config'); const config = { url: i.url, org: i.org, bucket: i.bucket, measurement: i.measurement, field: i.field, guidTag: i.guidTag, matchAttribute: i.matchAttribute ?? DEFAULT_INFLUX_CONFIG.matchAttribute, unit: i.unit }; return c.commit(() => { if (JSON.stringify(readInfluxConfig()) !== i.expected_config_json) throw stale('Native Influx configuration changed.'); saveInfluxConfig(config, i.token); const saved = JSON.stringify(readInfluxConfig()) === JSON.stringify(config); if (!saved) throw invalidInput('invalid-value', 'Native Influx selection was refused or not persisted.'); return { saved, configuration: config }; }); }),
  coordination('layers.exportReview', 'Export the configured registry review through the exact native Layers BCF ZIP writer. Reads the native review identity/topics and never publishes content.', ['network', 'artifact'], idSchema, async (i, c) => { const [{ LayerRegistryClient }, { layerReviewArtifact }] = await Promise.all([import('@/lib/layers/registry-client'), import('@/lib/layers/review-artifact')]); const client = LayerRegistryClient.fromCollabConfig(useViewerStore.getState().collabSelfToken ?? undefined); if (!client) throw unavailable('Native layer registry is not configured.'); const review = await client.getReview(i.id); if (review.id !== i.id) throw internal('Native registry returned another review identity.'); const artifact = await layerReviewArtifact(review); return c.artifacts.create({ filename: artifact.filename, mimeType: 'application/zip', data: artifact.data }); }),
  coordination<{ files: Array<{ name: string; content: string }>; expected_model_ids: string[]; expected_mutation_version: number }>('layers.loadStack', 'Open an explicit IFCX stack using the exact native Load layer stack canonical composition loader. Current federation and mutation revision must match the inspected source before replacement; admitted reconstruction drains to actual native result.', ['configuration', 'view'], {
    type: 'object', properties: { files: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 500 }, content: { type: 'string', minLength: 1, maxLength: 5000000 } }, required: ['name', 'content'], additionalProperties: false } }, expected_model_ids: { type: 'array', maxItems: 1000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 200 } }, expected_mutation_version: { type: 'integer', minimum: 0 } }, required: ['files', 'expected_model_ids', 'expected_mutation_version'], additionalProperties: false,
  }, async (i, c) => {
    const [{ coordinationComposition }, { collectChangedModels, totalChangeCount }] = await Promise.all([
      import('@/services/coordination-loader'), import('@/lib/export/model-changes'),
    ]);
    const host = coordinationComposition();
    const files = i.files.map(file => new File([file.content], file.name, { type: 'application/json' }));
    const expectedIds = JSON.stringify([...i.expected_model_ids].sort());
    const checkAdmission = () => {
      const state = useViewerStore.getState();
      if (JSON.stringify([...state.models.keys()].sort()) !== expectedIds || state.mutationVersion !== i.expected_mutation_version) {
        throw stale('Native federation or IFC edits changed before composition replacement.');
      }
      if (totalChangeCount(collectChangedModels(state)) > 0) {
        throw unavailable('Loading a stack replaces the federation; export or discard the unexported edits first.');
      }
    };
    return c.commitAsync(async () => {
      checkAdmission();
      const previousStack = useViewerStore.getState().layerStack;
      await host.loadFederatedIfcx(files, checkAdmission);
      const loaded = useViewerStore.getState();
      if (loaded.layerStack === previousStack || !loaded.layerStack.length) throw internal('Native IFCX stack loading did not produce a composition.');
      const requested = i.files.map(file => {
        try { return (JSON.parse(file.content) as { header?: { id?: unknown } }).header?.id; } catch { return undefined; }
      });
      if (requested.some(id => typeof id !== 'string' || !loaded.layerStack.some(entry => entry.file.header.id === id))) {
        throw internal('Native IFCX stack loading did not admit every requested layer.');
      }
      return { state: 'loaded', layers: loaded.layerStack.map(entry => entry.id), model_ids: [...loaded.models.keys()] };
    });
  }),
];
