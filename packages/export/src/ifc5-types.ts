/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared option, result, and document types for IFC5 (IFCX) export.
 */

import type { IfcxEncodedImage, RoundedInteger } from '@ifc-lite/ifcx';
import type { UnrepresentedPropertySet } from './ifc5-export-helpers.js';
import type { StepGeoreferencingOptions } from './step-coordinate-options.js';
import type { PropertyCollision } from './ifc5-pset-properties.js';
import type { Ifc5GeoreferenceLeftOut } from './ifc5-georeference.js';
import type { Ifc5ElementRef, Ifc5LeftOutElement } from './ifc5-left-out.js';
import type { Ifc5LeftOutProperty } from './ifc5-property-units.js';
import type { Ifc5LeftOutQuantity } from './ifc5-quantities.js';

/** Options for IFC5 export */
export interface Ifc5ExportOptions {
  /** Original image bytes keyed by exact MeshTextureRef.url; retained in IFCX without recompression. */
  textureSources?: ReadonlyMap<string, IfcxEncodedImage>;
  /** Author name */
  author?: string;
  /** Data version identifier */
  dataVersion?: string;
  /** Include geometry as USD meshes (default: true) */
  includeGeometry?: boolean;
  /** Include properties (default: true) */
  includeProperties?: boolean;
  /** Apply mutations (default: true if mutation view provided) */
  applyMutations?: boolean;
  /** Georeferencing edits, merged over the source unless `applyMutations` is false. What IFCX cannot hold is named in the result (#14805). */
  georefMutations?: StepGeoreferencingOptions['georefMutations'];
  /** Pretty print JSON (default: true) */
  prettyPrint?: boolean;
  /** Only export visible entities */
  visibleOnly?: boolean;
  /** The file is laid over its source: of the entities in `isolatedEntityIds` it holds what they state, but no parent or
   *  root entry, except for elements the session created or moved. A
   *  move is in it if they name the element, a relation that places it or the parent whose removal moved it. An element of the source keeps its path, so an edited
   *  GlobalId is not in the file but named in the result. Not together with `preserveStep`, nor with geometry:
   *  the shapes stay those of the source, so set `includeGeometry` to false when the exporter has any (default: false). */
  changesOnly?: boolean;
  /** Hidden entity IDs (local expressIds) */
  hiddenEntityIds?: Set<number>;
  /** Isolated entity IDs (local expressIds, null = no isolation) */
  isolatedEntityIds?: Set<number> | null;
  /** Only export properties and quantities with known IFC5 schemas (default: true).
   *  When false, all IFC4 properties and quantities are exported even if they lack
   *  an official IFC5 schema definition (viewer may show warnings). */
  onlyKnownProperties?: boolean;
  /** Only export the elements of the model and what hangs in its spatial tree (default: true).
   *  An element without a container or parent is written at the top of the file (#14869).
   *  When true, relationship entities (IfcRel*), type objects, materials,
   *  and other non-spatial entities are excluded from the output. */
  onlyTreeEntities?: boolean;
  /**
   * A namespace prefix to remove from GlobalId-derived node paths (#4444). A
   * store reconstructed from a shared room keys its entities by room path,
   * `/<slotId>/<GlobalId>`; the slot is the room's namespace, not the
   * model's. `/m1` leaves the slash after it (`/<GlobalId>`, the paths a
   * single-model room exports), `/m1/` takes it as well (`<GlobalId>`, the
   * path in the original file, #14966). GlobalIds outside the prefix are
   * untouched.
   */
  stripPathPrefix?: string;
  /** Preserve lossless STEP provenance under inline-schema `ifclite::step::*` attributes (default: false). */
  preserveStep?: boolean;
}

/** Result of IFC5 export */
export interface Ifc5ExportResult {
  /** IFCX JSON content */
  content: string;
  /** Statistics */
  stats: {
    nodeCount: number;
    propertyCount: number;
    /** Mesh nodes written: one per element in one colour, else one per colour, or per piece when textured (#14901). */
    meshCount: number;
    fileSize: number;
    /** Psets the exporter could not represent (see {@link recordIfEmptyPset}, #5201); check this is 0 before treating the export as complete. `unrepresentedPropertySets` names each one. */
    skippedCount: number;
    unrepresentedPropertySets: UnrepresentedPropertySet[];
    /** Official-schema flat keys two psets on one entity disagreed on (#5376). With `onlyKnownProperties: false` every value also went out pset-qualified (`valueLost: false`). */
    propertyCollisions: PropertyCollision[];
    /** Integer properties beyond 2^53 that are, or will be read as, rounded numbers (#14585). */
    roundedIntegers: RoundedInteger[];
    /** Elements asked for that are not in the file, with the reason; what `visibleOnly` filters out is not listed (#14869). */
    leftOutElements: Ifc5LeftOutElement[];
    /** Elements in the file without the parametric data (`ifcxparam::*`) they have in the IFCX source, because the session changed them,
     *  the options leave out their shape or properties, or their stored shape does not fit their inputs (#14872). */
    parametricDataLeftOut: Ifc5ElementRef[];
    /** Elements in a `changesOnly` file whose edited GlobalId is not in it: the path is what finds them in the source (#14869). */
    globalIdsLeftOut: Ifc5ElementRef[];
    /** Groups that are no system, such as an IfcGroup or IfcAsset: IFCX cannot state which elements belong to them (#14922). */
    groupMembersLeftOut: Ifc5ElementRef[];
    /** Quantities that are not in the file, each with its set and the reason (#14955). */
    quantitiesLeftOut: Ifc5LeftOutQuantity[];
    /** What of the georeferencing is not in the file, and why (#14805). */
    georeferencingLeftOut: Ifc5GeoreferenceLeftOut[];
    /** Properties that are not in the file because of their unit or value, each with its set and the reason (#14990). */
    propertiesLeftOut: Ifc5LeftOutProperty[];
    /** Rejected root attribute choices (e.g. PredefinedType incompatible with the target class, #15380). */
    warnings?: string[];
    /** Present once per export when a server-opened model converted length quantities with a non-1 project scale (#15311). */
    serverLengthUnitNote?: string;
  };
}

/** IFCX file structure */
export interface IfcxFileOutput {
  header: {
    id: string;
    ifcxVersion: string;
    dataVersion: string;
    author: string;
    timestamp: string;
  };
  imports: { uri: string }[];
  schemas: Record<string, unknown>;
  data: IfcxNodeOutput[];
}

/** IFCX node in output */
export interface IfcxNodeOutput {
  path: string;
  children?: Record<string, string | null>;
  inherits?: Record<string, string | null>;
  attributes?: Record<string, unknown>;
}
