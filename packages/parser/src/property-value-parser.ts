/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property VALUE parsing for the on-demand STEP extraction path: decodes a
 * single `IfcProperty` subtype entity (IfcPropertySingleValue,
 * IfcPropertyEnumeratedValue, IfcPropertyBoundedValue, IfcPropertyListValue,
 * IfcPropertyTableValue, IfcPropertyReferenceValue, IfcComplexProperty) into
 * the `{ type, value, values?, dataType? }` shape the property panel/query
 * layer consumes. Split out of on-demand-extractors.ts to stay under the
 * module-size budget.
 */

import type { PropertyRecordView } from './current-property-record.js';
import type { IfcAttributeValue, IfcEntity } from './types.js';
import { reportNominalReference } from './property-reports.js';
import type { EntityExtractor } from './entity-extractor.js';
import { holdsInteger, PropertyValueType } from '@ifc-lite/data';
import type { PropertyValue } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { carrySourceKind, decodedStepArray, isDecodedTyped, nominalTargets, typedIntegerDigits } from './decoded-step-kind.js';
import { resolvePropertyReferenceValue } from './property-reference-value.js';
import { ComplexPropertyBudget, resolveComplexPropertyValue } from './property-complex-value.js';

export { resolveComplexPropertyValue };

// ============================================================================
// Property Value Parsing Helpers
// ============================================================================

/** One decoded `IfcProperty`. `dataType` is the IFC type of the value (for a
 *  list or enumeration, the one type all members share). `dataTypeMixed`
 *  marks an `IfcPropertyTableValue`, whose columns carry different types by
 *  design, so no single `dataType` exists (#5224). */
export interface ParsedIfcPropertyValue {
    type: number;
    value: PropertyValue;
    values?: string[];
    dataType?: string;
    dataTypeMixed?: true;
    /**
     * Which `IfcProperty` subtype carried the value, when it is not a single
     * value. `values` then holds the candidates a rule reads: every member of
     * an enumerated or list value, every cell of a table (#5475).
     */
    structure?: 'enumerated' | 'bounded' | 'list' | 'table' | 'reference' | 'complex';
    /** `IfcComplexProperty` only: each nested property, by its own `Name`, decoded the same way (#5475). */
    members?: ExtractedProperty[];
    /**
     * The IFC type of each entry of `values`, index for index (`undefined` for
     * an untyped member). Set only when the members do not share one
     * `dataType` (a table, or a list mixing types), so a consumer converting
     * units can treat each member by its own measure (#7395).
     */
    valueDataTypes?: Array<string | undefined>;
}

/** One property as the on-demand extractors return it: the parsed value
 *  plus its name and, when the file declares one, its explicit unit. */
export interface ExtractedProperty extends ParsedIfcPropertyValue {
    name: string;
    unit?: string;
    unitSiScale?: number;
    /** Additive SI offset of `unit` (°F), when it has one. */
    unitSiOffset?: number;
}

/** The IFC type every typed member of a list shares, or `undefined` when a
 *  member is untyped or the types differ. */
function sharedMemberType(members: unknown[]): string | undefined {
    let shared: string | undefined;
    for (const m of members) {
        if (!isDecodedTyped(m)) return undefined;
        const t = m[0].toUpperCase();
        if (shared !== undefined && shared !== t) return undefined;
        shared = t;
    }
    return shared;
}

/** The display string and IFC type of each member, dropping null members
 *  from both together so the two arrays stay index-aligned. */
function memberValues(members: unknown[]): { values: string[]; types: Array<string | undefined> } {
    const values: string[] = [];
    const types: Array<string | undefined> = [];
    for (const m of members) {
        if (isDecodedTyped(m)) {
            const v = typedIntegerDigits(m) ?? String(m[1]);
            if (v === 'null' || v === 'undefined') continue;
            values.push(v);
            types.push(m[0].toUpperCase());
        } else {
            const v = String(m);
            if (v === 'null' || v === 'undefined') continue;
            values.push(v);
            types.push(undefined);
        }
    }
    return { values, types };
}

/** `valueDataTypes` for members without a shared `dataType`, when any member is typed. */
function memberTypesExtra(dataType: string | undefined, types: Array<string | undefined>): { valueDataTypes?: Array<string | undefined> } {
    return !dataType && types.some((t) => t !== undefined) ? { valueDataTypes: types } : {};
}

/** Public mutation write markers and parsed STEP values share one decoder
 * (#7119). Only direct slots and their list members need normalization;
 * walking arbitrary nested file graphs would add unbounded work here. */
export function parsedWriteValue(value: IfcAttributeValue): IfcAttributeValue {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if ('typed' in value) return decodedStepArray([value.typed.type, value.typed.value], true);
        if ('real' in value) return value.real;
    }
    return value;
}

/**
 * Parse a property entity's value based on its IFC type.
 * Handles all 6 IfcProperty subtypes:
 * - IfcPropertySingleValue: direct value
 * - IfcPropertyEnumeratedValue: list of enum values → joined string
 * - IfcPropertyBoundedValue: upper/lower bounds → "value [min – max]"
 * - IfcPropertyListValue: list of values → joined string
 * - IfcPropertyTableValue: defining/defined value pairs → "Table(N rows)"
 * - IfcPropertyReferenceValue: `#<id>` of the reference (slot 3); `parsePropertyValueWithComplex` reads the referenced Name instead
 */
export function parsePropertyValue(propEntity: IfcEntity): ParsedIfcPropertyValue {
    const attrs = (propEntity.attributes || []).map(value => {
        if (!Array.isArray(value)) return parsedWriteValue(value);
        const mapped = value.map(parsedWriteValue);
        carrySourceKind(value, mapped);
        return mapped;
    });
    const typeUpper = propEntity.type.toUpperCase();

    switch (typeUpper) {
        case 'IFCPROPERTYENUMERATEDVALUE': {
            // [Name, Description, EnumerationValues (list), EnumerationReference]
            const enumValues = attrs[2];
            if (Array.isArray(enumValues)) {
                const { values, types } = memberValues(enumValues);
                // Surface the raw value list separately so IDS facet
                // checks can iterate "any matching value passes". The
                // joined display string remains the primary `value`
                // for visualisation/property-table consumers.
                const dataType = sharedMemberType(enumValues);
                return { type: 0, value: values.join(', ') || null, values, structure: 'enumerated',
                    ...(dataType ? { dataType } : {}), ...memberTypesExtra(dataType, types) };
            }
            return { type: 0, value: null };
        }

        case 'IFCPROPERTYBOUNDEDVALUE': {
            // [Name, Description, UpperBoundValue, LowerBoundValue, Unit, SetPointValue]
            // `attrs` holds copies of typed values, so the digits are read from the record.
            const [upperText, lowerText, setPointText] = [2, 3, 5].map((slot) => numberText(propEntity.attributes?.[slot]));
            let display = setPointText ?? upperText ?? lowerText ?? '';
            if (lowerText != null && upperText != null) {
                display += ` [${lowerText} – ${upperText}]`;
            }
            // Surface every defined bound as a candidate value — IDS
            // bounded-property checks pass when ANY of the bounds /
            // setpoint matches the constraint, per upstream ifctester.
            const candidates: string[] = [];
            for (const text of [lowerText, upperText, setPointText]) {
                if (text != null && !candidates.includes(text)) candidates.push(text);
            }
            // Carry the IFC-declared measure tag so the IDS-side data
            // type comparison and unit conversion both work.
            const inferDataType = (attr: unknown): string | undefined => {
                if (isDecodedTyped(attr)) {
                    return attr[0].toUpperCase();
                }
                return undefined;
            };
            const dataType =
                inferDataType(attrs[5]) ||
                inferDataType(attrs[2]) ||
                inferDataType(attrs[3]);
            return {
                type: display ? 1 : 0,
                value: display || null,
                structure: 'bounded',
                ...(candidates.length > 0 ? { values: candidates } : {}),
                ...(dataType ? { dataType } : {}),
            };
        }

        case 'IFCPROPERTYLISTVALUE': {
            // [Name, Description, ListValues (list), Unit]
            const listValues = attrs[2];
            if (Array.isArray(listValues)) {
                const { values, types } = memberValues(listValues);
                const dataType = sharedMemberType(listValues);
                return { type: 0, value: values.join(', ') || null, values, structure: 'list',
                    ...(dataType ? { dataType } : {}), ...memberTypesExtra(dataType, types) };
            }
            return { type: 0, value: null };
        }

        case 'IFCPROPERTYTABLEVALUE': {
            // [Name, Description, DefiningValues, DefinedValues, ...]
            const definingValues = attrs[2];
            const definedValues = attrs[3];
            const rowCount = Array.isArray(definingValues) ? definingValues.length : 0;
            if (rowCount > 0 && Array.isArray(definedValues) && Array.isArray(definingValues)) {
                // Surface both defining and defined values as candidate
                // matches — IDS table-value checks pass when ANY entry
                // matches the constraint (per upstream ifctester).
                const { values, types } = memberValues([...definingValues, ...definedValues]);
                // Tables mix types per column (label / length / …), so
                // there is no single dataType. Say so explicitly: an IDS
                // dataType check then falls through to a value match
                // against the candidates, as upstream ifctester does. An
                // absent dataType anywhere else means "unknown" and fails
                // such a check (#5224).
                return {
                    type: 0,
                    value: `Table (${rowCount} rows)`,
                    values,
                    dataTypeMixed: true,
                    structure: 'table',
                    ...memberTypesExtra(undefined, types),
                };
            }
            return { type: 0, value: null };
        }

        case 'IFCPROPERTYREFERENCEVALUE': {
            // [Name, Description, UsageName, PropertyReference]. Without a
            // store the referenced object cannot be read, so only its id is
            // known; `parsePropertyValueWithComplex` reads its Name (#5475).
            const refValue = attrs[3];
            return typeof refValue === 'number'
                ? { type: 0, value: `#${refValue}`, structure: 'reference' }
                : { type: 0, value: null, structure: 'reference' };
        }

        default: {
            // IfcPropertySingleValue and fallback: [Name, Description, NominalValue, Unit]
            const nominalValue = attrs[2];
            let type: number = PropertyValueType.String;
            let value: PropertyValue = nominalValue as PropertyValue;
            let dataType: string | undefined;

            // Handle typed values like IFCBOOLEAN(.T.), IFCREAL(1.5)
            if (isDecodedTyped(nominalValue)) {
                const innerValue = nominalValue[1];
                const typeName = nominalValue[0].toUpperCase();
                dataType = typeName;

                if (typeName.includes('BOOLEAN')) {
                    type = PropertyValueType.Boolean;
                    value = innerValue === '.T.' || innerValue === true;
                } else if (typeName.includes('LOGICAL')) {
                    type = PropertyValueType.Logical;
                    // Preserve .U. (unknown) as null; .T./.F. as boolean
                    if (innerValue === '.U.' || innerValue === '.X.') {
                        value = null;
                    } else {
                        value = innerValue === '.T.' || innerValue === true;
                    }
                } else if (typeof innerValue === 'number') {
                    // Preserve the IFC-declared numeric measure (IFCREAL,
                    // IFCINTEGER, IFCLENGTHMEASURE, IFCAREAMEASURE, …) —
                    // the source explicitly tagged the value, so don't
                    // re-infer from JS number-ness (which would
                    // misclassify e.g. `IFCREAL(0.0)` as integer).
                    // IfcCountMeasure is NUMBER through IFC4X2. Fractional counts
                    // need the Real column to avoid truncation in the Integer column.
                    const integer = typeName === 'IFCINTEGER' ||
                        (typeName === 'IFCCOUNTMEASURE' && Number.isInteger(innerValue));
                    if (integer) {
                        type = PropertyValueType.Integer;
                    } else if (
                        typeName === 'IFCREAL' ||
                        typeName.endsWith('MEASURE') ||
                        typeName.endsWith('RATIO')
                    ) {
                        type = PropertyValueType.Real;
                    } else if (Number.isInteger(innerValue)) {
                        type = PropertyValueType.Integer;
                    } else {
                        type = PropertyValueType.Real;
                    }
                    // The decoder keeps digits on the original tuple, before attrs maps it.
                    value = holdsInteger(typeName)
                        ? typedIntegerDigits(propEntity.attributes?.[2]) ?? innerValue
                        : innerValue;
                } else {
                    type = PropertyValueType.String;
                    value = String(innerValue);
                }
            } else if (typeof nominalValue === 'number') {
                type = Number.isInteger(nominalValue) ? PropertyValueType.Integer : PropertyValueType.Real;
            } else if (typeof nominalValue === 'boolean') {
                type = PropertyValueType.Boolean;
            } else if (nominalValue !== null && nominalValue !== undefined) {
                // Normalize untagged STEP enumeration tokens. Conformant IFC wraps
                // booleans as IFCBOOLEAN(.T.) (handled above), but some authoring
                // tools emit the bare tokens directly in the NominalValue slot.
                if (nominalValue === '.T.') {
                    type = PropertyValueType.Boolean;
                    value = true;
                } else if (nominalValue === '.F.') {
                    type = PropertyValueType.Boolean;
                    value = false;
                } else if (nominalValue === '.U.' || nominalValue === '.X.') {
                    type = PropertyValueType.Logical;
                    value = null;
                } else {
                    value = String(nominalValue);
                }
            }

            return { type, value, ...(dataType ? { dataType } : {}) };
        }
    }
}

/** Extract a numeric value from a possibly typed STEP value. */
export function extractNumericValue(attr: unknown): number | null {
    if (typeof attr === 'number') return attr;
    if (isDecodedTyped(attr) && typeof attr[1] === 'number') return attr[1];
    return null;
}

/** The number of a possibly typed STEP value as text, with every digit of an INTEGER beyond 2^53. */
function numberText(attr: IfcAttributeValue | undefined): string | null {
    const value = attr === undefined ? undefined : parsedWriteValue(attr);
    const number = extractNumericValue(value);
    return typedIntegerDigits(value) ?? (number === null ? null : String(number));
}

/** Copy the optional parts of a decoded value onto an extracted property. */
export function copyParsedExtras(entry: ExtractedProperty, parsed: ParsedIfcPropertyValue): void {
    if (parsed.values) entry.values = parsed.values;
    if (parsed.dataType) entry.dataType = parsed.dataType;
    if (parsed.dataTypeMixed) entry.dataTypeMixed = true;
    if (parsed.structure) entry.structure = parsed.structure;
    if (parsed.members) entry.members = parsed.members;
    if (parsed.valueDataTypes) entry.valueDataTypes = parsed.valueDataTypes;
}

/** NominalValue is an IfcValue. A STEP reference in this slot cannot stand
 * for its numeric id, even when a record with that id exists. #16153 */
function invalidNominalReference(
    store: IfcDataStore, entity: IfcEntity,
): boolean {
    const id = entity.expressId;
    if (!store.source?.length || !entity.attributes) return false;
    const target = nominalTargets.get(entity.attributes);
    if (target === undefined) return false;
    reportNominalReference(store, id, entity.attributes[0], target);
    return true;
}

/** Dispatch a pset member to {@link resolveComplexPropertyValue} for
 *  `IfcComplexProperty`, else the single-entity {@link parsePropertyValue}. */
export function parsePropertyValueWithComplex(
    store: IfcDataStore,
    extractor: EntityExtractor,
    propEntity: IfcEntity,
    budget?: ComplexPropertyBudget, view?: PropertyRecordView
): ParsedIfcPropertyValue {
    const type = propEntity.type.toUpperCase();
    if (type === 'IFCCOMPLEXPROPERTY') {
        return resolveComplexPropertyValue(store, extractor, propEntity, budget, view);
    }
    if (type === 'IFCPROPERTYREFERENCEVALUE') {
        return resolvePropertyReferenceValue(store, extractor, propEntity, view);
    }
    if (type === 'IFCPROPERTYSINGLEVALUE' && invalidNominalReference(store, propEntity)) {
        return { type: PropertyValueType.Reference, value: null, structure: 'reference' };
    }
    return parsePropertyValue(propEntity);
}
