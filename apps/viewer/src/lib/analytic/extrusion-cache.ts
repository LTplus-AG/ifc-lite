/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { type ExtrusionDefinitions } from '@ifc-lite/geometry';
import { AnalyticProductCache, diagnosticsByProductId, type AnalyticSourceModel } from './analytic-product-cache';

type Instance = ExtrusionDefinitions['instances'][number][number];
type Definition = ExtrusionDefinitions['sources'][number];

export interface ProductExtrusions {
  occurrences: { instance: Instance; definition: Definition | null }[];
  diagnostics: string[];
  /** Metres per length unit of the product's own project. */
  lengthUnitScale: number;
}

/** The f64 a source key's 16 hex digits stand for; `fallback` when they are not one. */
function scaleFromBits(bits: string | undefined, fallback: number): number {
  if (!bits || !/^[0-9a-f]{16}$/i.test(bits)) return fallback;
  const scale = new DataView(BigUint64Array.of(BigInt(`0x${bits}`)).buffer).getFloat64(0, true);
  return Number.isFinite(scale) && scale > 0 ? scale : fallback;
}

/** Selected-product source records, keyed by the retained IFC source identity. */
export class ExtrusionCache extends AnalyticProductCache<ExtrusionDefinitions, ProductExtrusions> {
  protected override extract(model: AnalyticSourceModel, ids: readonly number[]): Promise<ExtrusionDefinitions | null> {
    return this.decode(model, (processor, bytes) => processor.extractExtrusionDefinitions(bytes, new Uint32Array(ids)));
  }

  protected override products(result: ExtrusionDefinitions, ids: readonly number[]): Map<number, ProductExtrusions> {
    // The source key includes representation context, not just a solid ID.
    const sources = new Map(result.sources.map((definition) => [JSON.stringify(definition.key), definition]));
    const diagnosticsById = diagnosticsByProductId(result.diagnostics);
    return new Map(ids.map((id) => [id, {
      occurrences: (result.instances[id] ?? []).map((instance) => ({
        instance, definition: sources.get(JSON.stringify(instance.source)) ?? null,
      })),
      diagnostics: diagnosticsById.get(String(id)) ?? [],
      // A file can hold projects with different units (#14634); the source key has the scale of the product's own.
      lengthUnitScale: scaleFromBits(result.instances[id]?.[0]?.source.length_unit_scale_bits, result.length_unit_scale),
    }]));
  }
}

export const selectedExtrusionCache = new ExtrusionCache();
