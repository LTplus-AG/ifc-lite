/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcQuery } from '@ifc-lite/query';
import { ProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { entityProjectUnits, entityUnitContexts } from '@/lib/units/entity-project-units';
import type { EntityRef } from '@/store/types';
import { effectiveSelectedClass } from './effectiveSelectedClass';
import { propertyDisplayValue, quantityDisplayValue } from './propertyDisplayValue';
import { effectiveElementData } from './effectiveElementData';

/**
 * Values are compared across at most this many elements. Counts and the
 * element list always cover the whole selection; reading every property of a
 * select-all on a large model would stall the panel for seconds.
 */
const SUMMARY_VALUE_LIMIT = 500;

/** Element rows listed, and so named, before the rest collapse into "N more elements". */
const ELEMENT_LIST_LIMIT = 50;

/** One selected model as the summary reads it. */
interface SummarySource {
  store: IfcDataStore | null;
  view: MutablePropertyView | undefined;
  modelName: string;
}

/** A shared row: `value` is the common display value, or null when it varies. */
export interface SummaryRow { name: string; value: string | null; distinct: number }
interface SummaryGroup { name: string; rows: SummaryRow[] }
interface SummaryElement { ref: EntityRef; name: string; className: string }

interface SelectionSummary {
  total: number;
  compared: number;
  byClass: Array<{ label: string; count: number }>;
  byModel: Array<{ modelId: string; label: string; count: number }>;
  /** The listed elements only: the first {@link ELEMENT_LIST_LIMIT} of the selection. */
  elements: SummaryElement[];
  attributes: SummaryRow[];
  properties: SummaryGroup[];
  quantities: SummaryGroup[];
  quantityUnavailable: Array<{ modelId: string; expressId: number; reason: string }>;
}

/**
 * One element's values, keyed `group\u0000name`. Formatted on demand: most are
 * not shared, so never shown. That happens after every element is read, so a
 * reader must return its own records and not reuse them for the next element.
 */
type ElementValues = Map<string, () => string>;

/**
 * The rows every element added so far carries, in first-seen order. Values are
 * formatted at the end and for these rows only; `empty` tells the caller that
 * further elements cannot bring a row back, so their values need no reading.
 */
class SharedRows {
  private shared: Map<string, Array<() => string>> | null = null;

  get initialized(): boolean { return this.shared !== null; }
  get empty(): boolean { return this.shared?.size === 0; }
  has(key: string): boolean { return this.shared !== null && this.shared.has(key); }

  add(values: ElementValues): void {
    if (!this.shared) {
      const next = new Map<string, Array<() => string>>();
      for (const [key, value] of values) next.set(key, [value]);
      this.shared = next;
      return;
    }
    for (const [key, seen] of this.shared) {
      const value = values.get(key);
      if (value) seen.push(value);
      else this.shared.delete(key);
    }
  }

  rows(): Map<string, SummaryRow> {
    const out = new Map<string, SummaryRow>();
    if (!this.shared) return out;
    for (const [key, values] of this.shared) {
      const distinct = new Set<string>();
      for (let i = 0; i < values.length; i++) distinct.add(values[i]());
      const common = distinct.size === 1 ? distinct.values().next().value : undefined;
      const name = key.slice(key.indexOf('\u0000') + 1);
      out.set(key, { name, value: common !== undefined ? common : null, distinct: distinct.size });
    }
    return out;
  }
}

function grouped(rows: Map<string, SummaryRow>): SummaryGroup[] {
  const groups = new Map<string, SummaryRow[]>();
  for (const [key, row] of rows) {
    const group = key.slice(0, key.indexOf('\u0000'));
    let bucket = groups.get(group);
    if (!bucket) {
      bucket = [];
      groups.set(group, bucket);
    }
    bucket.push(row);
  }
  const result: SummaryGroup[] = [];
  for (const [name, groupRows] of groups) result.push({ name, rows: groupRows });
  return result;
}

const classCollator = new Intl.Collator();

/**
 * What a multi-selection has in common (#5900): how many elements of each
 * class and model, and every attribute, property and quantity the compared
 * elements all carry, with its value when they agree. Values compare as the
 * panel displays them (unit conversion included), and edits made this session
 * count, because the panel shows those too.
 */
export function summarizeSelection(
  refs: EntityRef[],
  sourceFor: (modelId: string) => SummarySource | null,
  unitDisplayOverrides: Record<string, string>,
  locale: string,
): SelectionSummary {
  const sources = new Map<string, SummarySource | null>();
  const cachedSourceFor = (modelId: string): SummarySource | null => {
    if (sources.has(modelId)) return sources.get(modelId) ?? null;
    const resolved = sourceFor(modelId);
    sources.set(modelId, resolved);
    return resolved;
  };
  const queries = new Map<string, IfcQuery | null>();
  const units = new Map<string, (expressId: number) => { value: ProjectUnits; available: boolean }>();
  const queryFor = (modelId: string, store: IfcDataStore | null) => {
    if (!queries.has(modelId)) queries.set(modelId, store ? new IfcQuery(store) : null);
    return queries.get(modelId) ?? null;
  };
  const unitsFor = (modelId: string, store: IfcDataStore | null, view: MutablePropertyView | undefined, expressId: number) => {
    let read = units.get(modelId);
    if (!read) {
      if (store && (store.schemaVersion === 'IFC5' || view)) {
        const contexts = entityUnitContexts(store, view);
        read = (id) => {
          const current = contexts.of(id);
          return { value: current.value ?? ProjectUnits.empty(), available: current.status !== 'unavailable' };
        };
      } else {
        const declared = store && entityProjectUnits(store);
        read = (id) => ({ value: declared?.of(id) ?? ProjectUnits.empty(), available: true });
      }
      units.set(modelId, read);
    }
    return read(expressId);
  };

  // Single pass over the full selection for counts, model labels, and the first
  // ELEMENT_LIST_LIMIT named rows — avoids allocating a 60K intermediate array
  // or calling sourceFor() 60K times.
  const byClassCounts = new Map<string, number>();
  const byModelCounts = new Map<string, number>();
  const modelLabels = new Map<string, string>();
  const listed: SummaryElement[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const source = cachedSourceFor(ref.modelId);
    const className = effectiveSelectedClass(source?.store, source?.view, ref.expressId) ?? 'Unknown';
    byClassCounts.set(className, (byClassCounts.get(className) ?? 0) + 1);
    const prevModelCount = byModelCounts.get(ref.modelId);
    if (prevModelCount === undefined) {
      byModelCounts.set(ref.modelId, 1);
      modelLabels.set(ref.modelId, source?.modelName ?? ref.modelId);
    } else {
      byModelCounts.set(ref.modelId, prevModelCount + 1);
    }
    if (i < ELEMENT_LIST_LIMIT) {
      const name = queryFor(ref.modelId, source?.store ?? null)?.entity(ref.expressId).name;
      listed.push({ ref, name: name || `${className} #${ref.expressId}`, className });
    }
  }

  const sharedAttributes = new SharedRows();
  const sharedProperties = new SharedRows();
  const sharedQuantities = new SharedRows();
  const quantityUnavailable: Array<{ modelId: string; expressId: number; reason: string }> = [];
  const comparedCount = Math.min(refs.length, SUMMARY_VALUE_LIMIT);
  for (let i = 0; i < comparedCount; i++) {
    const ref = refs[i];
    const source = cachedSourceFor(ref.modelId);
    const readAttributes = !sharedAttributes.empty;
    const readPsets = !sharedProperties.empty;
    // A session view can refuse a quantity read, and every refusal is reported below; a plain source read cannot.
    const readQsets = !sharedQuantities.empty || source?.view !== undefined;
    if (!readAttributes && !readPsets && !readQsets) continue;

    const store = source?.store ?? null;
    // Asked for by a value being formatted: reading a model's units walks its source.
    let cachedUnitCtx: { value: ProjectUnits; available: boolean } | undefined;
    const unitContext = () => (cachedUnitCtx ??= unitsFor(ref.modelId, store, source?.view, ref.expressId));
    const data = effectiveElementData(ref.expressId, queryFor(ref.modelId, store), source?.view, {
      attributes: readAttributes,
      psets: readPsets,
      qsets: readQsets,
    }, store?.schemaVersion);
    if (data.quantityStatus === 'unavailable') {
      quantityUnavailable.push({ modelId: ref.modelId, expressId: ref.expressId, reason: data.quantityReason ?? 'Unknown occurrence coverage' });
    }

    if (readAttributes) {
      const attributes: ElementValues = new Map();
      const filterExisting = sharedAttributes.initialized;
      for (const [name, value] of data.attributes) {
        const key = `\u0000${name}`;
        if (filterExisting && !sharedAttributes.has(key)) continue;
        attributes.set(key, () => String(value));
      }
      sharedAttributes.add(attributes);
    }

    if (readPsets) {
      const properties: ElementValues = new Map();
      const filterExisting = sharedProperties.initialized;
      for (const pset of data.psets) {
        for (const prop of pset.properties) {
          const key = `${pset.name}\u0000${prop.name}`;
          if (filterExisting && !sharedProperties.has(key)) continue;
          properties.set(key, () => {
            const ctx = unitContext();
            return propertyDisplayValue(prop, ctx.value, unitDisplayOverrides, ctx.available, locale).full;
          });
        }
      }
      sharedProperties.add(properties);
    }

    if (!sharedQuantities.empty) {
      const quantities: ElementValues = new Map();
      const filterExisting = sharedQuantities.initialized;
      for (const qset of data.qsets) {
        for (const q of qset.quantities) {
          const key = `${qset.name}\u0000${q.name}`;
          if (filterExisting && !sharedQuantities.has(key)) continue;
          quantities.set(key, () => {
            const ctx = unitContext();
            return quantityDisplayValue(q, ctx.value, unitDisplayOverrides, locale, ctx.available);
          });
        }
      }
      sharedQuantities.add(quantities);
    }
  }

  const byClass: Array<{ label: string; count: number }> = [];
  for (const [label, count] of byClassCounts) byClass.push({ label, count });
  byClass.sort((a, b) => b.count - a.count || classCollator.compare(a.label, b.label));

  const byModel: Array<{ modelId: string; label: string; count: number }> = [];
  for (const [modelId, count] of byModelCounts) {
    byModel.push({ modelId, count, label: modelLabels.get(modelId) ?? modelId });
  }

  return {
    total: refs.length,
    compared: comparedCount,
    byClass,
    byModel,
    elements: listed,
    attributes: [...sharedAttributes.rows().values()],
    properties: grouped(sharedProperties.rows()),
    quantities: grouped(sharedQuantities.rows()), quantityUnavailable,
  };
}
