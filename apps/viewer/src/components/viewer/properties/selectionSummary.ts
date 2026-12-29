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

  get empty(): boolean { return this.shared?.size === 0; }

  add(values: ElementValues): void {
    if (!this.shared) {
      this.shared = new Map([...values].map(([key, value]) => [key, [value]]));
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
    for (const [key, values] of this.shared ?? []) {
      const distinct = new Set(values.map((value) => value()));
      const [common] = distinct;
      const name = key.slice(key.indexOf('\u0000') + 1);
      out.set(key, { name, value: distinct.size === 1 && common !== undefined ? common : null, distinct: distinct.size });
    }
    return out;
  }
}

function grouped(rows: Map<string, SummaryRow>): SummaryGroup[] {
  const groups = new Map<string, SummaryRow[]>();
  for (const [key, row] of rows) {
    const group = key.slice(0, key.indexOf('\u0000'));
    groups.set(group, [...(groups.get(group) ?? []), row]);
  }
  return [...groups].map(([name, groupRows]) => ({ name, rows: groupRows }));
}

function countBy<T>(items: T[], keyOf: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
}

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

  const elements = refs.map((ref) => {
    const source = sourceFor(ref.modelId);
    const className = effectiveSelectedClass(source?.store, source?.view, ref.expressId) ?? 'Unknown';
    return { ref, className, modelLabel: source?.modelName ?? ref.modelId };
  });
  // A name can cost a read of the element's source record, so only listed elements get one.
  const listed = elements.slice(0, ELEMENT_LIST_LIMIT).map(({ ref, className }): SummaryElement => {
    const name = queryFor(ref.modelId, sourceFor(ref.modelId)?.store ?? null)?.entity(ref.expressId).name;
    return { ref, name: name || `${className} #${ref.expressId}`, className };
  });

  const sharedAttributes = new SharedRows();
  const sharedProperties = new SharedRows();
  const sharedQuantities = new SharedRows();
  const quantityUnavailable: Array<{ modelId: string; expressId: number; reason: string }> = [];
  const compared = elements.slice(0, SUMMARY_VALUE_LIMIT);
  for (const { ref } of compared) {
    const source = sourceFor(ref.modelId);
    const store = source?.store ?? null;
    // Asked for by a value being formatted: reading a model's units walks its source.
    const unitContext = () => unitsFor(ref.modelId, store, source?.view, ref.expressId);
    const data = effectiveElementData(ref.expressId, queryFor(ref.modelId, store), source?.view, {
      attributes: !sharedAttributes.empty,
      psets: !sharedProperties.empty,
      // A session view can refuse a quantity read, and every refusal is reported below; a plain source read cannot.
      qsets: !sharedQuantities.empty || source?.view !== undefined,
    }, store?.schemaVersion);
    if (data.quantityStatus === 'unavailable') quantityUnavailable.push({ modelId: ref.modelId, expressId: ref.expressId, reason: data.quantityReason ?? 'Unknown occurrence coverage' });

    const attributes: ElementValues = new Map();
    for (const [name, value] of data.attributes) attributes.set(`\u0000${name}`, () => String(value));
    sharedAttributes.add(attributes);

    const properties: ElementValues = new Map();
    for (const pset of data.psets) {
      for (const prop of pset.properties) {
        properties.set(`${pset.name}\u0000${prop.name}`, () => propertyDisplayValue(prop, unitContext().value, unitDisplayOverrides, unitContext().available, locale).full);
      }
    }
    sharedProperties.add(properties);

    const quantities: ElementValues = new Map();
    for (const qset of data.qsets) {
      for (const q of qset.quantities) {
        quantities.set(`${qset.name}\u0000${q.name}`, () => quantityDisplayValue(q, unitContext().value, unitDisplayOverrides, locale, unitContext().available));
      }
    }
    sharedQuantities.add(quantities);
  }

  const byModel = countBy(elements, (e) => e.ref.modelId);
  return {
    total: refs.length,
    compared: compared.length,
    byClass: [...countBy(elements, (e) => e.className)]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    byModel: [...byModel].map(([modelId, count]) => ({
      modelId, count, label: elements.find((e) => e.ref.modelId === modelId)?.modelLabel ?? modelId,
    })),
    elements: listed,
    attributes: [...sharedAttributes.rows().values()],
    properties: grouped(sharedProperties.rows()),
    quantities: grouped(sharedQuantities.rows()), quantityUnavailable,
  };
}
