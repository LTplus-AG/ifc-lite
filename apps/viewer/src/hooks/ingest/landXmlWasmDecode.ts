/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Strict decoders and WASM lifecycle helpers shared by LandXML WASM adapters. */

import { IfcAPI } from '@ifc-lite/wasm';
import { initLandXmlWasm } from './landXmlWasmInit.js';
import type { LandXmlCapabilityDiagnostic, LandXmlSuperelevation } from './landXmlSemantics.js';

export function record(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`LandXML WASM returned an invalid ${context}`);
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown, context: string): string {
  if (typeof value !== 'string') throw new Error(`LandXML WASM returned an invalid ${context}`);
  return value;
}

export function finite(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`LandXML WASM returned an invalid ${context}`);
  }
  return value;
}

export function array(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`LandXML WASM returned an invalid ${context}`);
  return value;
}

export function properties(value: unknown, context: string): Record<string, string> {
  const raw = record(value, context);
  return Object.fromEntries(Object.entries(raw).map(([name, property]) => [name, string(property, `${context} ${name}`)]));
}

export function nullableString(value: unknown, context: string): string | null {
  // `serde_wasm_bindgen` omits `None` struct fields rather than always
  // materialising them as JavaScript `null`.
  return value === null || value === undefined ? null : string(value, context);
}

export function nullableFinite(value: unknown, context: string): number | null {
  return value === null || value === undefined ? null : finite(value, context);
}

export function nullableBoolean(value: unknown, context: string): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'boolean') throw new Error(`LandXML WASM returned an invalid ${context}`);
  return value;
}

export function strings(value: unknown, context: string): string[] {
  return array(value, context).map((entry, index) => string(entry, `${context} ${index}`));
}

export function decodeCapabilityDiagnostics(value: unknown, prefix: string): LandXmlCapabilityDiagnostic[] {
  return array(value, `${prefix} capability diagnostics`).map((entry, index): LandXmlCapabilityDiagnostic => {
    const diagnostic = record(entry, `${prefix} capability diagnostic ${index}`);
    return {
      code: string(diagnostic.code, `${prefix} capability diagnostic ${index} code`),
      sourceId: nullableString(diagnostic.source_id, `${prefix} capability diagnostic ${index} source id`),
      sourcePath: string(diagnostic.source_path, `${prefix} capability diagnostic ${index} source path`),
      message: string(diagnostic.message, `${prefix} capability diagnostic ${index} message`),
    };
  });
}

export function decodeSuperelevations(value: unknown, prefix: string, nestedEventContext = false): LandXmlSuperelevation[] {
  return array(value, `${prefix}superelevations`).map((entry, itemIndex) => {
    const parsed = record(entry, `${prefix}superelevation ${itemIndex}`);
    return {
      sourceId: string(parsed.source_id, `${prefix}superelevation ${itemIndex} source id`),
      staStart: nullableFinite(parsed.sta_start, `${prefix}superelevation ${itemIndex} start`),
      staEnd: nullableFinite(parsed.sta_end, `${prefix}superelevation ${itemIndex} end`),
      events: array(parsed.events, `${prefix}superelevation ${itemIndex} events`).map((event, eventIndex) => {
        const item = record(event, `${prefix}superelevation ${itemIndex} event ${eventIndex}`);
        const ctx = nestedEventContext ? `${prefix}superelevation ${itemIndex} event ${eventIndex}` : 'superelevation event';
        return {
          sourceId: string(item.source_id, `${ctx} source id`),
          kind: string(item.kind, `${ctx} kind`),
          value: nullableString(item.value, `${ctx} value`),
        };
      }),
    };
  });
}

export async function withLandXmlWasmApi<T>(fn: (api: IfcAPI) => T): Promise<T> {
  await initLandXmlWasm();
  const api = new IfcAPI();
  try { return fn(api); }
  finally { api.free(); }
}
