/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Decode Parquet-encoded data model from server.
 */

import { ensureParquetInit } from './parquet-decoder.js';
import { flagColumn } from './parquet-nullable.js';
import { decodeDataModelTail, readLengthPrefixedSection, readRequiredSection } from './data-model-tail.js';
import { readParquetToArrow } from './parquet-row-groups.js';
import { ServerEntityIndex } from './server-entity-index.js';

// `DataModel.entities` is a `ServerEntityIndex`: re-exported with its row types so
// this module stays the one import for a decoded payload (and for the index's tests).
export { ServerEntityIndex, type EntityMetadata, type ServerEntityColumns } from './server-entity-index.js';

interface Property {
  property_name: string;
  property_value: string;
  property_type: string;
  /** Raw IFC measure/value type tag (e.g. "IFCLENGTHMEASURE"), when present.
   *  Added with the data-model v3 payload; `undefined` for older servers. */
  data_type?: string;
  /** IfcPropertyTableValue: no single `data_type` by design (#5224). v7 payload. */
  data_type_mixed?: true;
  /** Candidate value array for multi-valued properties (enumerated / bounded /
   *  list / table), for IDS any-match checks. v5 payload; absent otherwise. */
  values?: string[];
  unit_scale?: number;
  unit_status?: string;
  unit_symbol?: string;
}

interface PropertySet {
  pset_id: number;
  pset_name: string;
  properties: Property[];
}

export interface Quantity {
  quantity_name: string;
  quantity_value: number;
  quantity_type: string;
  unit_scale?: number;
  unit_status?: string;
  unit_symbol?: string;
}

export interface QuantitySet {
  qset_id: number;
  qset_name: string;
  method_of_measurement?: string;
  quantities: Quantity[];
}

interface Relationship {
  rel_type: string;
  relating_id: number;
  related_id: number;
  /** Express id of the `IfcRel*` entity this row came from. v6 payload (issue
   *  #3860); `undefined` for older servers. `0` on the synthetic
   *  `TYPEHASPROPERTYSETS` rows, which no IFC entity declares. */
  rel_id?: number;
}

interface SpatialNode {
  entity_id: number;
  parent_id: number;
  level: number;
  path: string;
  type_name: string;
  name?: string;
  elevation?: number;
  children_ids: number[];
  element_ids: number[];
}

interface SpatialHierarchy {
  nodes: SpatialNode[];
  project_id: number;
  element_to_storey: Map<number, number>;
  element_to_building: Map<number, number>;
  element_to_site: Map<number, number>;
  element_to_space: Map<number, number>;
}

/** A classification reference associated with one element. */
export interface ClassificationAssociation {
  element_id: number;
  /** Classification system name (`IfcClassification.Name`). */
  system_name?: string;
  /** Code / `IfcClassificationReference.Identification`. */
  identification?: string;
  /** Human-readable reference name. */
  name?: string;
  /** Location / URI. */
  location?: string;
}

/** A material (or one material layer) associated with an element. */
export interface MaterialAssociation {
  element_id: number;
  /** IfcRelAssociatesMaterial id; absent on older server payloads. */
  association_id?: number;
  definition_id?: number;
  member_count?: number;
  /** Effective resolved definition kind (a *Usage is reported as its set);
   * absent on older server payloads. */
  kind?: 'IfcMaterial' | 'IfcMaterialLayerSet' | 'IfcMaterialProfileSet' | 'IfcMaterialConstituentSet' | 'IfcMaterialList';
  /** Name of a layer, profile, or constituent set; absent for a single material or list. */
  set_name?: string;
  /** 0-based member index within its set or list (0 for a single material). */
  layer_index: number;
  /** Tapered profiles retain an independent member index at each endpoint. */
  profile_position?: 'Start' | 'End';
  profile_id?: number;
  profile_type?: string;
  profile_name?: string;
  material_name: string;
  /** Whether IfcMaterial.Name was present, including an authored empty string. */
  material_name_present?: boolean;
  material_id?: number;
  member_name?: string;
  material_category?: string;
  fraction?: number;
  /** Layer thickness in metres (already unit-scaled); absent if not a layer. */
  thickness?: number;
  is_ventilated?: boolean;
  category?: string;
}

/** A document associated with an element. */
export interface DocumentAssociation {
  element_id: number;
  identification?: string;
  name?: string;
  location?: string;
  description?: string;
}

export interface DataModel {
  entities: ServerEntityIndex;
  propertySets: Map<number, PropertySet>;
  quantitySets: Map<number, QuantitySet>;
  relationships: Relationship[];
  /**
   * Classification references per element (`IfcRelAssociatesClassification`).
   * Empty when served by an older server / cache that predates this field.
   */
  classifications: ClassificationAssociation[];
  /** Materials / material layers per element (`IfcRelAssociatesMaterial`). */
  materials: MaterialAssociation[];
  /** Documents per element (`IfcRelAssociatesDocument`). */
  documents: DocumentAssociation[];
  spatialHierarchy: SpatialHierarchy;
}

/**
 * Decode data model from Parquet buffer. Bulk string columns use toArray()
 * instead of per-element .get() (10-20x faster, no per-row UTF-8 decode); a
 * NULLABLE numeric column is the exception — see `nullableFloat64Column` in
 * `parquet-nullable.ts` for why toArray() alone silently turns a null into 0.
 *
 * Format: [entities_len][entities_data][properties_len][properties_data][quantities_len][quantities_data][relationships_len][relationships_data][spatial_len][spatial_data]
 */
export async function decodeDataModel(data: ArrayBuffer): Promise<DataModel> {
  // Initialize WASM module (only runs once)
  const parquet = await ensureParquetInit();
  // Ambient types in `vendor-types.d.ts` cover `tableFromIPC` and `Table`.
  const arrow = await import('apache-arrow');

  const view = new DataView(data);
  let offset = 0;

  // Read entities Parquet section
  let section = readRequiredSection(view, data, 0, data.byteLength, offset, 'entities');
  const entitiesData = section.data;
  offset = section.offset;

  // Read properties Parquet section
  section = readRequiredSection(view, data, 0, data.byteLength, offset, 'properties');
  const propertiesData = section.data;
  offset = section.offset;

  // Read quantities Parquet section
  section = readRequiredSection(view, data, 0, data.byteLength, offset, 'quantities');
  const quantitiesData = section.data;
  offset = section.offset;

  // Read relationships Parquet section
  section = readRequiredSection(view, data, 0, data.byteLength, offset, 'relationships');
  const relationshipsData = section.data;
  offset = section.offset;

  // Read spatial Parquet section
  section = readRequiredSection(view, data, 0, data.byteLength, offset, 'spatial');
  const spatialData = section.data;
  offset = section.offset;

  // Read an optional appended length-prefixed section. Returns null only when
  // no length prefix remains — i.e. an older server/cache that omits the
  // classification/material/document tables (see the writer in
  // parquet_data_model.rs). Once a prefix is present, a zero length or a length
  // that overruns the buffer means the payload is malformed, so we throw rather
  // than silently dropping data as if it were an old payload.
  const readOptionalSection = (label: string): Uint8Array<ArrayBuffer> | null => {
    const r = readLengthPrefixedSection(view, data, 0, data.byteLength, offset, label, false);
    offset = r.offset;
    return r.data;
  };
  const classificationsData = readOptionalSection('classifications');
  const materialsData = readOptionalSection('materials');
  const documentsData = readOptionalSection('documents');

  const readTable = (bytes: Uint8Array<ArrayBuffer>) => readParquetToArrow(parquet, arrow, bytes);
  const entitiesArrow = await readTable(entitiesData);
  const propertiesArrow = await readTable(propertiesData);
  const relationshipsArrow = await readTable(relationshipsData);

  // OPTIMIZED: Extract ALL columns as arrays upfront
  // This is MUCH faster than calling .get(i) millions of times
  // toArray() decodes all strings in one pass vs per-element offset lookup + UTF-8 decode
  const entityIds = entitiesArrow.getChild('entity_id')?.toArray() as Uint32Array;
  const hasGeometry = flagColumn(entitiesArrow, 'has_geometry');
  const typeNames = entitiesArrow.getChild('type_name')?.toArray() as string[];
  const globalIds = entitiesArrow.getChild('global_id')?.toArray() as (string | null)[];
  const names = entitiesArrow.getChild('name')?.toArray() as (string | null)[];
  // Description and object_type may not be present in older server versions
  const descriptions = entitiesArrow.getChild('description')?.toArray() as (string | null)[] | undefined;
  const objectTypes = entitiesArrow.getChild('object_type')?.toArray() as (string | null)[] | undefined;
  // tag / predefined_type arrive with the v4 payload (issue #1765).
  const tags = entitiesArrow.getChild('tag')?.toArray() as (string | null)[] | undefined;
  const predefinedTypes = entitiesArrow.getChild('predefined_type')?.toArray() as (string | null)[] | undefined;

  // Keep the extracted columns as-is — no per-entity Map or objects (issue
  // #1841: V8 caps Map at 2^24 entries; rows materialize lazily on access).
  const entities = new ServerEntityIndex({
    count: entityIds.length,
    expressId: entityIds,
    typeName: typeNames,
    globalId: globalIds,
    name: names,
    description: descriptions,
    objectType: objectTypes,
    tag: tags,
    predefinedType: predefinedTypes,
    hasGeometry,
  });

  // OPTIMIZED: Extract all property columns as arrays upfront
  const psetIds = propertiesArrow.getChild('pset_id')?.toArray() as Uint32Array;
  const psetNamesArr = propertiesArrow.getChild('pset_name')?.toArray() as string[];
  const propertyNamesArr = propertiesArrow.getChild('property_name')?.toArray() as string[];
  const propertyValuesArr = propertiesArrow.getChild('property_value')?.toArray() as string[];
  const propertyTypesArr = propertiesArrow.getChild('property_type')?.toArray() as string[];
  // Additive v3 column — absent (undefined) for older-server payloads.
  const dataTypesArr = propertiesArrow.getChild('data_type')?.toArray() as (string | null)[] | undefined;
  // Additive v5 column: JSON-encoded candidate arrays, sparse (issue #1766).
  const valuesJsonArr = propertiesArrow.getChild('values_json')?.toArray() as (string | null)[] | undefined;
  const dataTypeMixedCol = propertiesArrow.getChild('data_type_mixed'); // v7 (#5224)
  const propUnitScale = propertiesArrow.getChild('unit_scale');
  const propUnitStatus = propertiesArrow.getChild('unit_status')?.toArray() as (string | null)[] | undefined;
  const propUnitSymbol = propertiesArrow.getChild('unit_symbol')?.toArray() as (string | null)[] | undefined;

  const propertySets = new Map<number, PropertySet>();
  for (let i = 0; i < psetIds.length; i++) {
    const psetId = psetIds[i];
    if (!propertySets.has(psetId)) {
      propertySets.set(psetId, {
        pset_id: psetId,
        pset_name: psetNamesArr[i] ?? '',
        properties: [],
      });
    }
    const pset = propertySets.get(psetId)!;
    pset.properties.push({
      property_name: propertyNamesArr[i] ?? '',
      property_value: propertyValuesArr[i] ?? '',
      property_type: propertyTypesArr[i] ?? '',
      data_type: dataTypesArr?.[i] ?? undefined,
      values: parseValuesJson(valuesJsonArr?.[i]),
      ...(dataTypeMixedCol?.get(i) === true ? { data_type_mixed: true as const } : {}),
      ...(propUnitScale?.get(i) != null ? { unit_scale: Number(propUnitScale.get(i)) } : {}),
      ...(propUnitStatus?.[i] ? { unit_status: propUnitStatus[i] as string } : {}),
      ...(propUnitSymbol?.[i] ? { unit_symbol: propUnitSymbol[i] as string } : {}),
    });
  }

  // OPTIMIZED: Parse quantities Parquet table
  const quantitiesArrow = await readTable(quantitiesData);

  // Extract all quantity columns as arrays upfront
  const qsetIds = quantitiesArrow.getChild('qset_id')?.toArray() as Uint32Array;
  const qsetNamesArr = quantitiesArrow.getChild('qset_name')?.toArray() as string[];
  const methodsArr = quantitiesArrow.getChild('method_of_measurement')?.toArray() as (string | null)[];
  const quantityNamesArr = quantitiesArrow.getChild('quantity_name')?.toArray() as string[];
  const quantityValuesArr = quantitiesArrow.getChild('quantity_value')?.toArray() as Float64Array;
  const quantityTypesArr = quantitiesArrow.getChild('quantity_type')?.toArray() as string[];
  const qtyUnitScale = quantitiesArrow.getChild('unit_scale');
  const qtyUnitStatus = quantitiesArrow.getChild('unit_status')?.toArray() as (string | null)[] | undefined;
  const qtyUnitSymbol = quantitiesArrow.getChild('unit_symbol')?.toArray() as (string | null)[] | undefined;

  const quantitySets = new Map<number, QuantitySet>();
  for (let i = 0; i < qsetIds.length; i++) {
    const qsetId = qsetIds[i];
    if (!quantitySets.has(qsetId)) {
      quantitySets.set(qsetId, {
        qset_id: qsetId,
        qset_name: qsetNamesArr[i] ?? '',
        method_of_measurement: methodsArr[i] || undefined,
        quantities: [],
      });
    }
    const qset = quantitySets.get(qsetId)!;
    qset.quantities.push({
      quantity_name: quantityNamesArr[i] ?? '',
      quantity_value: quantityValuesArr[i] ?? 0,
      quantity_type: quantityTypesArr[i] ?? '',
      ...(qtyUnitScale?.get(i) != null ? { unit_scale: Number(qtyUnitScale.get(i)) } : {}),
      ...(qtyUnitStatus?.[i] ? { unit_status: qtyUnitStatus[i] as string } : {}),
      ...(qtyUnitSymbol?.[i] ? { unit_symbol: qtyUnitSymbol[i] as string } : {}),
    });
  }

  // OPTIMIZED: Extract relationship columns as arrays
  const relTypesArr = relationshipsArrow.getChild('rel_type')?.toArray() as string[];
  const relatingIds = relationshipsArrow.getChild('relating_id')?.toArray() as Uint32Array;
  const relatedIds = relationshipsArrow.getChild('related_id')?.toArray() as Uint32Array;
  // rel_id arrives with the v6 payload (issue #3860). An older server sends no
  // such column: leave the field absent rather than defaulting to 0, so a
  // caller can tell "no id on the wire" from the genuine 0 on synthetic rows.
  const relIds = relationshipsArrow.getChild('rel_id')?.toArray() as Uint32Array | undefined;

  // Pre-allocate array for better performance
  const relationships: Relationship[] = new Array(relatingIds.length);
  for (let i = 0; i < relatingIds.length; i++) {
    relationships[i] = {
      rel_type: relTypesArr[i] ?? '',
      relating_id: relatingIds[i],
      related_id: relatedIds[i],
    };
    if (relIds !== undefined) relationships[i].rel_id = relIds[i];
  }

  const tail = await decodeDataModelTail(spatialData, classificationsData, materialsData, documentsData, readTable);

  return {
    entities,
    propertySets,
    quantitySets,
    relationships,
    ...tail,
  };
}

/** Parse a v5 `values_json` cell into the candidate array; undefined for
 *  null/absent cells. A malformed cell is logged (never silently swallowed —
 *  it would make IDS fall back to the display value and risk a false result)
 *  and treated as no candidates so the rest of the payload still decodes. */
function parseValuesJson(cell: string | null | undefined): string[] | undefined {
  if (!cell) return undefined;
  try {
    const parsed = JSON.parse(cell);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed.map(String) : undefined;
  } catch (err) {
    console.warn(
      `[data-model-decoder] malformed values_json, dropping property candidates: ${String(cell).slice(0, 120)}`,
      err,
    );
    return undefined;
  }
}
