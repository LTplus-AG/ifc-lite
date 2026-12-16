/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ClassificationAssociation, DataModel, DocumentAssociation } from './data-model-decoder.js';
import { decodeMaterialAssociations } from './material-association-decoder.js';
import { nullableFloat64Column } from './parquet-nullable.js';
import type { DecodedTable } from './parquet-row-groups.js';

/**
 * Read one length-prefixed section: a little-endian u32 byte length followed
 * by that many bytes of data. Shared by every length-prefixed read in the
 * decoder (top-level entities/properties/quantities/relationships/spatial,
 * the nested spatial sub-sections, and the optional appended tables) so the
 * bounds check can't drift between call sites the way it did before (issue:
 * only the optional-section reader validated its length prefix — a
 * truncated *required* section instead surfaced as a raw `RangeError` from
 * `DataView.getUint32`/the `Uint8Array` constructor, deep inside
 * `decodeDataModel`, rather than the decoder's own clear error).
 *
 * `required: false` additionally tolerates the length prefix itself being
 * entirely absent (fewer than 4 bytes remaining) — that means an older
 * server/cache that predates this section, so it returns `null` rather than
 * throwing. `required: true` treats that same "prefix absent" condition as
 * truncation, since a required section must always be present.
 *
 * Once a length prefix IS present (either mode), `len === 0` is always
 * treated as malformed: a Parquet-encoded table carries file magic + schema
 * + footer bytes even with zero rows, so a genuine payload's length is never
 * zero (verified: an empty 6-column Arrow table written via
 * `parquet-wasm`'s `writeParquet` serializes to >900 bytes) — a zero-length
 * prefix only happens when the buffer was truncated exactly at the prefix.
 */
export function readLengthPrefixedSection(
  view: DataView,
  srcBuffer: ArrayBuffer,
  srcByteOffset: number,
  totalLength: number,
  offset: number,
  label: string,
  required: boolean
): { data: Uint8Array<ArrayBuffer> | null; offset: number } {
  if (offset + 4 > totalLength) {
    // An optional section is "absent" only when the buffer ends exactly here —
    // that is the older-payload shape. One to three trailing bytes is not an
    // absent section, it is a truncated length prefix, and reporting it as
    // absent would silently drop every optional section that follows.
    if (!required && offset === totalLength) return { data: null, offset };
    throw new Error(
      `Malformed data model: truncated ${label} section length prefix (remaining=${totalLength - offset})`
    );
  }
  const len = view.getUint32(offset, true);
  const next = offset + 4;
  if (len === 0 || next + len > totalLength) {
    throw new Error(
      `Malformed data model: truncated ${label} section (len=${len}, remaining=${totalLength - next})`
    );
  }
  return { data: new Uint8Array(srcBuffer, srcByteOffset + next, len), offset: next + len };
}

/** Required-section wrapper: `data` is guaranteed non-null (the shared
 *  helper throws rather than returning null when `required` is true). */
export function readRequiredSection(
  view: DataView,
  srcBuffer: ArrayBuffer,
  srcByteOffset: number,
  totalLength: number,
  offset: number,
  label: string
): { data: Uint8Array<ArrayBuffer>; offset: number } {
  const r = readLengthPrefixedSection(view, srcBuffer, srcByteOffset, totalLength, offset, label, true);
  return { data: r.data as Uint8Array<ArrayBuffer>, offset: r.offset };
}

/** Decode the spatial hierarchy and optional tables appended to the data model. */
export async function decodeDataModelTail(
  spatialData: Uint8Array<ArrayBuffer>,
  classificationsData: Uint8Array<ArrayBuffer> | null,
  materialsData: Uint8Array<ArrayBuffer> | null,
  documentsData: Uint8Array<ArrayBuffer> | null,
  readTable: (data: Uint8Array<ArrayBuffer>) => Promise<DecodedTable>,
): Promise<Pick<DataModel, 'classifications' | 'materials' | 'documents' | 'spatialHierarchy'>> {
  // Parse spatial hierarchy - format: [nodes_len][nodes_data][element_to_storey_len][element_to_storey_data]...
  const spatialView = new DataView(spatialData.buffer, spatialData.byteOffset, spatialData.byteLength);
  let spatialOffset = 0;

  // Read nodes table
  let spatialSection = readRequiredSection(
    spatialView, spatialData.buffer, spatialData.byteOffset, spatialData.byteLength, spatialOffset, 'spatial nodes'
  );
  const nodesData = spatialSection.data;
  spatialOffset = spatialSection.offset;

  // Read lookup tables
  spatialSection = readRequiredSection(
    spatialView, spatialData.buffer, spatialData.byteOffset, spatialData.byteLength, spatialOffset, 'element-to-storey lookup'
  );
  const elementToStoreyData = spatialSection.data;
  spatialOffset = spatialSection.offset;

  spatialSection = readRequiredSection(
    spatialView, spatialData.buffer, spatialData.byteOffset, spatialData.byteLength, spatialOffset, 'element-to-building lookup'
  );
  const elementToBuildingData = spatialSection.data;
  spatialOffset = spatialSection.offset;

  spatialSection = readRequiredSection(
    spatialView, spatialData.buffer, spatialData.byteOffset, spatialData.byteLength, spatialOffset, 'element-to-site lookup'
  );
  const elementToSiteData = spatialSection.data;
  spatialOffset = spatialSection.offset;

  spatialSection = readRequiredSection(
    spatialView, spatialData.buffer, spatialData.byteOffset, spatialData.byteLength, spatialOffset, 'element-to-space lookup'
  );
  const elementToSpaceData = spatialSection.data;
  spatialOffset = spatialSection.offset;

  // Read project_id (final u32)
  const projectId = spatialView.getUint32(spatialOffset, true);

  // OPTIMIZED: Parse nodes Parquet table with bulk array extraction
  const nodesArrow = await readTable(nodesData);

  // Extract ALL columns as arrays upfront (same optimization as entities)
  const spatialEntityIds = nodesArrow.getChild('entity_id')?.toArray() as Uint32Array;
  const parentIdsArr = nodesArrow.getChild('parent_id')?.toArray() as Uint32Array;
  const levels = nodesArrow.getChild('level')?.toArray() as Uint16Array;
  const pathsArr = nodesArrow.getChild('path')?.toArray() as string[];
  const spatialTypeNamesArr = nodesArrow.getChild('type_name')?.toArray() as string[];
  const spatialNamesArr = nodesArrow.getChild('name')?.toArray() as (string | null)[];
  const elevationsArr = nullableFloat64Column(nodesArrow, 'elevation');
  const childrenIdsList = nodesArrow.getChild('children_ids');
  const elementIdsList = nodesArrow.getChild('element_ids');

  // Pre-allocate array for spatial nodes
  const nodeCount = spatialEntityIds.length;
  const spatialNodes: DataModel['spatialHierarchy']['nodes'] = new Array(nodeCount);

  for (let i = 0; i < nodeCount; i++) {
    // For list arrays, we still need .get(i) but use spread for faster copy
    let childrenIds: number[] = [];
    let elementIds: number[] = [];

    if (childrenIdsList) {
      const childrenVector = childrenIdsList.get(i) as { toArray(): Uint32Array } | null;
      if (childrenVector) {
        // Use spread operator - slightly faster than Array.from for small arrays
        childrenIds = [...childrenVector.toArray()];
      }
    }

    if (elementIdsList) {
      const elementVector = elementIdsList.get(i) as { toArray(): Uint32Array } | null;
      if (elementVector) {
        elementIds = [...elementVector.toArray()];
      }
    }

    spatialNodes[i] = {
      entity_id: spatialEntityIds[i],
      parent_id: parentIdsArr[i] ?? 0,
      level: levels[i],
      path: pathsArr[i] ?? '',
      type_name: spatialTypeNamesArr[i] ?? '',
      name: spatialNamesArr[i] || undefined,
      elevation: elevationsArr?.[i] ?? undefined,
      children_ids: childrenIds,
      element_ids: elementIds,
    };
  }

  const parseLookupTable = async (tableData: Uint8Array<ArrayBuffer>): Promise<Map<number, number>> => {
    const arrowTable = await readTable(tableData);
    const elemIds = arrowTable.getChild('element_id')?.toArray() as Uint32Array;
    const spatIds = arrowTable.getChild('spatial_id')?.toArray() as Uint32Array;
    const map = new Map<number, number>();
    for (let i = 0; i < elemIds.length; i++) {
      map.set(elemIds[i], spatIds[i]);
    }
    return map;
  };

  // One at a time: each lookup table can hold a row per element, and
  // interleaved reads would keep several decoded row groups in wasm at once.
  const elementToStorey = await parseLookupTable(elementToStoreyData);
  const elementToBuilding = await parseLookupTable(elementToBuildingData);
  const elementToSite = await parseLookupTable(elementToSiteData);
  const elementToSpace = await parseLookupTable(elementToSpaceData);

  // Classification associations (issue #900). Absent on older caches.
  const classifications: ClassificationAssociation[] = [];
  if (classificationsData) {
    const t = await readTable(classificationsData);
    const elementIds = t.getChild('element_id')?.toArray() as Uint32Array;
    const systemNames = t.getChild('system_name')?.toArray() as (string | null)[];
    const identifications = t.getChild('identification')?.toArray() as (string | null)[];
    const namesArr = t.getChild('name')?.toArray() as (string | null)[];
    const locations = t.getChild('location')?.toArray() as (string | null)[];
    for (let i = 0; i < elementIds.length; i++) {
      classifications.push({
        element_id: elementIds[i],
        system_name: systemNames?.[i] || undefined,
        identification: identifications?.[i] || undefined,
        name: namesArr?.[i] || undefined,
        location: locations?.[i] || undefined,
      });
    }
  }

  const materials = materialsData
    ? decodeMaterialAssociations(await readTable(materialsData))
    : [];

  // Document associations (issue #900).
  const documents: DocumentAssociation[] = [];
  if (documentsData) {
    const t = await readTable(documentsData);
    const elementIds = t.getChild('element_id')?.toArray() as Uint32Array;
    const identifications = t.getChild('identification')?.toArray() as (string | null)[];
    const namesArr = t.getChild('name')?.toArray() as (string | null)[];
    const locations = t.getChild('location')?.toArray() as (string | null)[];
    const descriptions = t.getChild('description')?.toArray() as (string | null)[];
    for (let i = 0; i < elementIds.length; i++) {
      documents.push({
        element_id: elementIds[i],
        identification: identifications?.[i] || undefined,
        name: namesArr?.[i] || undefined,
        location: locations?.[i] || undefined,
        description: descriptions?.[i] || undefined,
      });
    }
  }

  return {
    classifications,
    materials,
    documents,
    spatialHierarchy: {
      nodes: spatialNodes,
      project_id: projectId,
      element_to_storey: elementToStorey,
      element_to_building: elementToBuilding,
      element_to_site: elementToSite,
      element_to_space: elementToSpace,
    },
  };
}
