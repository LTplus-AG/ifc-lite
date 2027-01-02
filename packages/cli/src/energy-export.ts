/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  exportEnergyArtifact,
  exportRadianceFromIfc,
  exportUsdzFromIfc,
  StepExporter,
  type RadianceExportOptions,
  type RadianceExportResult,
  type UsdzExportOptions,
} from '@ifc-lite/export';
import { logger } from './logger.js';
import { resolveRetainedArchiveResources } from './loader.js';

async function withEffectiveBytes<T>(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  consume: (bytes: Uint8Array) => Promise<T>,
): Promise<T> {
  // Baking needs the original STEP records. Let the exporter report missing
  // source bytes when there are no records to use.
  if (mutationView?.hasPendingChanges() && store.source.byteLength > 0) {
    const schema = store.schemaVersion ?? 'IFC4';
    const baked = new StepExporter(store, mutationView).export({ schema, onWarnings: () => {} });
    for (const warning of baked.stats.warnings ?? []) logger.warn(warning);
    return consume(baked.content);
  }
  return store.source.withMaterializedAsync(consume);
}

async function exportEnergy(
  format: 'HBJSON' | 'DFJSON',
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  name: string,
): Promise<string> {
  return withEffectiveBytes(store, mutationView, async (bytes) => {
    const { text, warnings } = await exportEnergyArtifact(format, bytes, name);
    for (const warning of warnings) logger.warn(warning);
    return text;
  });
}

export function exportHbjson(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  name: string,
): Promise<string> {
  return exportEnergy('HBJSON', store, mutationView, name);
}

export function exportDfjson(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  name: string,
): Promise<string> {
  return exportEnergy('DFJSON', store, mutationView, name);
}

export async function exportUsdz(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  options: UsdzExportOptions,
): Promise<Uint8Array> {
  const retained = await resolveRetainedArchiveResources(store);
  if (retained?.incomplete) {
    logger.warn('Some sibling image resources in the .ifczip archive were omitted because they exceeded archive extraction limits.');
  }
  const mergedResources = retained && retained.resources.size > 0
    ? (options.resources ? new Map<string, Uint8Array>([...retained.resources, ...options.resources]) : retained.resources)
    : options.resources;
  const effectiveOptions = mergedResources ? { ...options, resources: mergedResources } : options;
  return withEffectiveBytes(store, mutationView, async (bytes) => {
    const result = await exportUsdzFromIfc(bytes, effectiveOptions);
    for (const warning of result.warnings) logger.warn(warning);
    return result.bytes;
  });
}

export function exportRadiance(
  store: IfcDataStore,
  mutationView: MutablePropertyView | null,
  options: RadianceExportOptions,
): Promise<RadianceExportResult> {
  return withEffectiveBytes(store, mutationView, async (bytes) => {
    const result = await exportRadianceFromIfc(bytes, options);
    for (const warning of result.warnings) logger.warn(warning);
    return result;
  });
}
