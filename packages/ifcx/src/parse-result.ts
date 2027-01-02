/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DerivedEntities, StringTable, SpatialHierarchy, EntityTable, PropertyTable, QuantityTable, RelationshipGraph } from '@ifc-lite/data';
import type { MeshData } from './geometry-extractor.js';
import type { PointCloudExtraction } from './pointcloud-extractor.js';
import type { IfcxGeoreference } from './georeference.js';
import type { MissingMaterial } from './param/missing-materials.js';
import type { EvaluationFile, Evaluator, ParamDiagnostic } from './param/evaluator.js';
import type { IfcxFile } from './types.js';
import type { ParametricScene } from './param/parametric-scene.js';

/**
 * Result of parsing an IFCX file.
 * Compatible with existing ifc-lite data structures.
 */
export interface IfcxParseResult {
  /** Columnar entity table */
  entities: EntityTable;
  /** Rows of `entities` the file does not state as such (a derived type or material): export writes the file's classes. */
  derivedEntities: DerivedEntities;
  /** Columnar property table */
  properties: PropertyTable;
  /** Columnar quantity table */
  quantities: QuantityTable;
  /** Relationship graph */
  relationships: RelationshipGraph;
  /** Resolved per-entity classifications extracted from `ifclite::classifications` attributes */
  classifications?: Map<number, Array<{
    system?: string;
    identification?: string;
    name?: string;
    location?: string;
    description?: string;
  }>>;
  /** Spatial hierarchy */
  spatialHierarchy: SpatialHierarchy;
  /** String table for interned strings */
  strings: StringTable;
  /** Parametric bake diagnostics for this composed scene, also delivered to the optional callback. */
  paramDiagnostics?: ParamDiagnostic[];
  /** A stored material reference has no node. This warning leaves values and geometry intact. */
  missingMaterials?: MissingMaterial[];
  /** With `retainParametric`, for a file with parametric occurrences: what it takes to evaluate one with other values. */
  parametric?: ParametricScene;
  /** Original opinions of a single parametric file, only when requested for draft editing. */
  draftSource?: IfcxFile;
  /** Pre-tessellated geometry meshes */
  meshes: MeshData[];
  /** Geometry retained for inspection after a failed bake check. Do not analyze or export it. */
  displayOnlyMeshes?: MeshData[];
  /** Decoded point clouds (pcd::base64, points::array, points::base64) */
  pointClouds: PointCloudExtraction[];
  /** Mapping from IFCX path to express ID */
  pathToId: Map<string, number>;
  /** Mapping from express ID to IFCX path */
  idToPath: Map<number, string>;
  /** Schema version */
  schemaVersion: 'IFC5';
  /** Factor from the file's length unit to metres: always `IFCX_LENGTH_UNIT_SCALE` (1), the unit IFCX defines. */
  lengthUnitScale: number;
  /** File size in bytes */
  fileSize: number;
  /** Number of entities */
  entityCount: number;
  /** Parse time in milliseconds */
  parseTime: number;
  /** Canonical IFC EXPRESS attributes carried by the IFCX georeference extension. */
  georeferencing?: IfcxGeoreference;
  /** Paths of the nodes that carry it; an inheriting node carries a copy. */
  georeferencePaths?: string[];
}

export interface IfcxParseOptions {
  /** Progress callback */
  onProgress?: (progress: { phase: string; percent: number }) => void;
  /** Optional evaluation of stale parametric geometry after composition. */
  evaluator?: Evaluator;
  /** Parametric occurrences that are stale, unresolved, invalid, failed, pending or unverified. */
  onParamDiagnostic?: (diagnostic: ParamDiagnostic) => void;
  /**
   * The ids earlier versions of this document were given, by path. A path in here keeps its id, any other gets a
   * number above all of them, so the id of a deleted entity is never given out again. For the next version, add the
   * result's `pathToId` to what was passed in. Each id is a whole number from 1 to 2147483647 and is given once.
   */
  knownIds?: ReadonlyMap<string, number>;
  /** Keep the parametric occurrences of the scene as `IfcxParseResult.parametric`. */
  retainParametric?: boolean;
  /** Called once with the definitions, data packages and meshes the file embeds, when it embeds any. */
  onEmbeddedDocuments?: (file: EvaluationFile) => void;
  /** With retainParametric, keep the single parsed file for drafting when it has pinned occurrences. */
  retainDraftSource?: boolean;
}

