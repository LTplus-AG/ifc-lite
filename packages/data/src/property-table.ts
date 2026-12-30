/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property table - columnar storage for property values
 * Optimized for filtering and aggregation
 */

import type { StringTable } from './string-table.js';
import { PropertyValueType } from './types.js';
import { groupPropertySetsByInstance } from './group-property-sets.js';
import {
  getPropertyValue,
  comparePropertyValues,
  writeIntegerColumns,
  writeNullNumber,
  __resetListParseWarningLatch,
} from './property-table-value.js';

import { largeIntegerDigits } from './large-integer.js';
import { literalUnitId } from './literal-unit.js';

export { comparePropertyValues, __resetListParseWarningLatch };

export interface PropertySet {
  name: string;
  globalId: string;
  properties: Property[];
  /** A door/window lining or panel set: its values are attributes of an IFC record, not `IfcProperty` rows, so it is read-only (an edit would export as a second `IfcPropertySet`). */
  predefined?: true;
}

export interface Property {
  name: string;
  type: PropertyValueType;
  value: PropertyValue;
  /** Candidate values of a multi-valued (enumerated / bounded / list / table) property — IDS facet checks pass when ANY matches (#1766). Absent for single values. */ values?: string[];
  /** Symbol of the property's own explicit `Unit`; an unresolvable unit reference is `#<id>` (#4833). Absent when the value is in the project's unit assignment. */
  unit?: string;
  /** Scale of the explicit `unit` to its SI base (`mm` → `1e-3`), only when it resolved; `unit` without it means "a unit we could not read": neither convertible nor project-unit. */ unitSiScale?: number;
  /** Additive SI offset of `unit` (°F: `si = value * unitSiScale + unitSiOffset`), only when it has one. */ unitSiOffset?: number;
  /** Raw IFC measure value type (e.g. "IFCVOLUMETRICFLOWRATEMEASURE") that resolves the file's declared display unit (#1573). Absent when the value type has no measure semantics. */
  dataType?: string;
  /** `IfcPropertyTableValue`: columns differ in type by design, so no single `dataType` (#5224). */ dataTypeMixed?: true;
  /** Subtype of a non-single value; rules read a list/enumerated/table `values` member by member (#5475). */ structure?: 'enumerated' | 'bounded' | 'list' | 'table' | 'reference' | 'complex';
}

export type PropertyValue = string | number | boolean | null | PropertyValue[];

export interface PropertyTable {
  readonly count: number;
  entityId: Uint32Array;
  psetName: Uint32Array;
  psetGlobalId: Uint32Array;
  propName: Uint32Array;
  propType: Uint8Array;
  valueString: Uint32Array;
  valueReal: Float64Array;
  valueInt: Int32Array;
  valueBool: Uint8Array;
  unitId: Int32Array;
  /** See {@link PropertyTableColumns.dataType}. */
  dataType?: Uint32Array;
  entityIndex: Map<number, number[]>;
  psetIndex: Map<number, number[]>;
  propIndex: Map<number, number[]>;
  getForEntity(expressId: number): PropertySet[];
  getPropertyValue(expressId: number, psetName: string, propName: string): PropertyValue | null;
  /**
   * Find entity ids whose property `propName` satisfies `operator`/`value`.
   * When `psetName` is given, only matches within that property set (a
   * same-named property in another pset does not match).
   */
  findByProperty(
    propName: string,
    operator: string,
    value: PropertyValue,
    psetName?: string,
  ): number[];
}

export class PropertyTableBuilder {
  private strings: StringTable;
  private rows: PropertyRow[] = [];
  
  constructor(strings: StringTable) {
    this.strings = strings;
  }
  
  add(row: PropertyRow): void {
    this.rows.push(row);
  }
  
  build(): PropertyTable {
    const count = this.rows.length;

    // Allocate columnar arrays
    const entityId = new Uint32Array(count);
    const psetName = new Uint32Array(count);
    const psetGlobalId = new Uint32Array(count);
    const propName = new Uint32Array(count);
    const propType = new Uint8Array(count);
    const valueString = new Uint32Array(count);
    const valueReal = new Float64Array(count);
    const valueInt = new Int32Array(count);
    const valueBool = new Uint8Array(count).fill(255); // 255 = null
    const unitId = new Int32Array(count).fill(-1);
    const dataType = this.rows.some((row) => row.dataType) ? new Uint32Array(count) : undefined;

    // Fill arrays
    for (let i = 0; i < count; i++) {
      const row = this.rows[i];

      entityId[i] = row.entityId;
      const psetNameIdx = this.strings.intern(row.psetName);
      const psetGlobalIdIdx = this.strings.intern(row.psetGlobalId);
      const propNameIdx = this.strings.intern(row.propName);

      psetName[i] = psetNameIdx;
      psetGlobalId[i] = psetGlobalIdIdx;
      propName[i] = propNameIdx;
      propType[i] = row.propType;

      // Store value based on type
      switch (row.propType) {
        case PropertyValueType.String:
        case PropertyValueType.Label:
        case PropertyValueType.Identifier:
        case PropertyValueType.Text:
        case PropertyValueType.Enum:
          valueString[i] = this.strings.intern(row.value as string);
          break;
        case PropertyValueType.Real: {
          if (row.value === null) {
            writeNullNumber({ valueReal, valueString }, i);
            break;
          }
          // A bounded display can be just digits. Store its text with NaN
          // to distinguish it from a scalar with the same digits, even in
          // the fixed-width cache format, which has no structure column.
          if (row.structure === 'bounded' && typeof row.value === 'string') {
            valueString[i] = this.strings.intern(row.value);
            valueReal[i] = NaN;
            break;
          }
          // IfcNumericMeasure can carry exact integer digits. Keep the double
          // as well for consumers that read the numeric column directly.
          const digits = typeof row.value === 'string' && row.dataType?.toUpperCase() === 'IFCNUMERICMEASURE'
            ? largeIntegerDigits(row.value)
            : null;
          if (digits !== null) valueString[i] = this.strings.intern(digits);
          valueReal[i] = row.value as number;
          break;
        }
        case PropertyValueType.Integer:
          if (row.value === null || (typeof row.value === 'number' && !Number.isFinite(row.value))) {
            writeNullNumber({ valueReal, valueString }, i);
          } else {
            writeIntegerColumns({ valueInt, valueReal, valueString }, i, row.value, this.strings);
          }
          break;
        case PropertyValueType.Boolean:
        case PropertyValueType.Logical:
          valueBool[i] = row.value === true ? 1 : row.value === false ? 0 : 255;
          break;
        case PropertyValueType.List:
          valueString[i] = this.strings.intern(JSON.stringify(row.value));
          break;
      }

      if (row.unitSymbol) {
        unitId[i] = literalUnitId(row.unitSymbol, this.strings);
      } else if (row.unitId !== undefined) {
        unitId[i] = row.unitId;
      }
      if (dataType && row.dataType) dataType[i] = this.strings.intern(row.dataType);
    }

    return propertyTableFromColumns(
      {
        count,
        entityId,
        psetName,
        psetGlobalId,
        propName,
        propType,
        valueString,
        valueReal,
        valueInt,
        valueBool,
        unitId,
        ...(dataType ? { dataType } : {}),
      },
      this.strings,
    );
  }
}

/**
 * Plain-data column representation of a `PropertyTable`. The three lookup
 * indices (entity/pset/prop → row indices) are intentionally absent — they
 * are derived from the parallel arrays in `propertyTableFromColumns`.
 */
export interface PropertyTableColumns {
  count: number;
  entityId: Uint32Array;
  psetName: Uint32Array;
  psetGlobalId: Uint32Array;
  propName: Uint32Array;
  propType: Uint8Array;
  valueString: Uint32Array;
  valueReal: Float64Array;
  valueInt: Int32Array;
  valueBool: Uint8Array;
  unitId: Int32Array;
  /** String index of each row's IFC measure type ({@link Property.dataType}), 0 for none. Absent when no row has one. */
  dataType?: Uint32Array;
}

/** Rebuild a live `PropertyTable` (closures + indices) from column data. */
export function propertyTableFromColumns(columns: PropertyTableColumns, strings: StringTable): PropertyTable {
  const {
    count,
    entityId,
    psetName,
    psetGlobalId,
    propName,
    propType,
    valueString,
    valueReal,
    valueInt,
    valueBool,
    unitId,
    dataType,
  } = columns;

  const minLen = Math.min(
    entityId.length, psetName.length, psetGlobalId.length, propName.length,
    propType.length, valueString.length, valueReal.length, valueInt.length,
    valueBool.length, unitId.length,
    dataType ? dataType.length : count,
  );
  if (!Number.isInteger(count) || count < 0 || count > minLen) {
    throw new RangeError(`Invalid PropertyTable column count: ${count}`);
  }

  const entityIndex = new Map<number, number[]>();
  const psetIndex = new Map<number, number[]>();
  const propIndex = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    addToIndex(entityIndex, entityId[i], i);
    addToIndex(psetIndex, psetName[i], i);
    addToIndex(propIndex, propName[i], i);
  }

  const table: PropertyTable = {
    count,
    entityId,
    psetName,
    psetGlobalId,
    propName,
    propType,
    valueString,
    valueReal,
    valueInt,
    valueBool,
    unitId,
    ...(dataType ? { dataType } : {}),
    entityIndex,
    psetIndex,
    propIndex,

    getForEntity: (id) => {
      const rowIndices = entityIndex.get(id) || [];
      return groupPropertySetsByInstance(
        rowIndices,
        psetName,
        psetGlobalId,
        propName,
        propType,
        strings,
        (idx) => getPropertyValue(table, idx, strings),
        dataType,
        unitId,
        valueReal,
      );
    },

    getPropertyValue: (id, pset, prop) => {
      const rowIndices = entityIndex.get(id) || [];
      const psetSlots = strings.slotsOf(pset);
      const propSlots = strings.slotsOf(prop);
      for (const idx of rowIndices) {
        if (psetSlots.includes(psetName[idx]) && propSlots.includes(propName[idx])) {
          return getPropertyValue(table, idx, strings);
        }
      }
      return null;
    },

    findByProperty: (prop, operator, value, pset) => {
      // When a property-set is named, only rows in that pset match; a property
      // of the same name in a different pset must not. An unknown pset name
      // matches nothing.
      const psetSlots = pset === undefined ? undefined : strings.slotsOf(pset);
      if (psetSlots?.length === 0) return [];
      const results: number[] = [];
      for (const idx of strings.rowsOf(propIndex, prop)) {
        if (psetSlots && !psetSlots.includes(psetName[idx])) continue;
        const propValue = getPropertyValue(table, idx, strings);
        if (comparePropertyValues(propValue, operator, value, table.propType[idx])) {
          results.push(entityId[idx]);
        }
      }
      return results;
    },
  };
  return table;
}

/** Extract column data from a `PropertyTable` for transport. */
export function propertyTableToColumns(table: PropertyTable): PropertyTableColumns {
  return {
    count: table.count,
    entityId: table.entityId,
    psetName: table.psetName,
    psetGlobalId: table.psetGlobalId,
    propName: table.propName,
    propType: table.propType,
    valueString: table.valueString,
    valueReal: table.valueReal,
    valueInt: table.valueInt,
    valueBool: table.valueBool,
    unitId: table.unitId,
    ...(table.dataType ? { dataType: table.dataType } : {}),
  };
}

interface PropertyRow {
  entityId: number;
  psetName: string;
  psetGlobalId: string;
  propName: string;
  propType: PropertyValueType;
  value: PropertyValue;
  /** Pass the source structure so a bounded Real stays display text. */
  structure?: Property['structure'];
  unitId?: number;
  unitSymbol?: string;
  dataType?: string;
}

function addToIndex(index: Map<number, number[]>, key: number, value: number): void {
  let list = index.get(key);
  if (!list) {
    list = [];
    index.set(key, list);
  }
  list.push(value);
}
