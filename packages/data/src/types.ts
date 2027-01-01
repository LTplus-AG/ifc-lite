/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Core types for columnar data structures */

import { IfcTypeEnum } from './ifc-type-enum.js';

export { IfcTypeEnum, IfcTypeEnumFromString, IfcTypeEnumToString } from './ifc-type-enum.js';

export enum PropertyValueType {
  String = 0,
  Real = 1,
  Integer = 2,
  Boolean = 3,
  Logical = 4,
  Label = 5,
  Identifier = 6,
  Text = 7,
  Enum = 8,
  Reference = 9,
  List = 10,
}

export enum QuantityType {
  Length = 0,
  Area = 1,
  Volume = 2,
  Count = 3,
  Weight = 4,
  Time = 5,
  /** `IfcQuantityNumber` — a dimensionless count-like value, IFC4X3+ only. */
  Number = 6,
}

export { RelationshipType } from './relationship-type.js';

export enum EntityFlags {
  /** Own `Representation` set (not `$`) — not a class guess, not aggregated children (#4666). */ HAS_GEOMETRY = 0b00000001,
  HAS_PROPERTIES = 0b00000010,
  HAS_QUANTITIES = 0b00000100,
  IS_TYPE = 0b00001000,
  IS_EXTERNAL = 0b00010000,
  HAS_OPENINGS = 0b00100000,
  IS_FILLING = 0b01000000,
}

export interface SpatialNode {
  expressId: number;
  type: IfcTypeEnum;
  name: string;
  /** IFC `LongName` (the descriptive name), when present and distinct from
   *  `name`. Spatial structure elements often carry an ISO 19650 code in `Name`
   *  ("01") and the human label in `LongName` ("Main Residence"); the hierarchy
   *  panel shows both (issue #1634). Undefined when the entity declares no
   *  LongName or it duplicates `name`. */
  longName?: string;
  elevation?: number;
  children: SpatialNode[];
  elements: number[];  // Direct elements: contained ones, then those aggregated here that nothing contains
}

export interface SpatialHierarchy {
  /** The file's first `IfcProject`. `spatialRoots` gives it together with the later ones. */
  project: SpatialNode;
  /** The other projects of a file that holds several, such as two merged models, in file order; absent for one project (#16085).
   *  The maps below cover the contents of every project. */
  laterProjects?: SpatialNode[];
  byStorey: Map<number, number[]>;    // storeyId -> element IDs
  byBuilding: Map<number, number[]>;  // buildingId -> element IDs
  bySite: Map<number, number[]>;      // siteId -> element IDs
  bySpace: Map<number, number[]>;     // spaceId -> element IDs
  storeyElevations: Map<number, number>;  // storeyId -> elevation (z)
  storeyHeights: Map<number, number>;     // storeyId -> floor-to-floor height (calculated from elevation differences)
  elementToStorey: Map<number, number>;  // elementId -> storeyId (reverse lookup); includes the spaces the storey aggregates (nested ones too), the elements contained in them, and aggregated parts
  /**
   * elementId -> the nearest spatial container node that ultimately contains
   * it, at ANY level (storey, IfcSpace / IfcSpatialZone, or an infrastructure
   * IfcBridgePart / IfcRoadPart / …). Unlike `elementToStorey` (storey-only),
   * this also records aggregated descendants of a directly-contained element
   * (e.g. an IfcBeam aggregated into an IfcElementAssembly that is contained in
   * an IfcBridgePart), so the "immediate Container" lookup resolves under
   * non-storey containers too. Optional: legacy / non-parser hierarchies that
   * predate it fall back to `elementToStorey`.
   */
  elementToContainer?: Map<number, number>;
  ambiguousStorey?: Set<number>;  // elementIds with >1 storey declared via direct ContainsElements in source (elementToStorey's answer was a tie-break, #4311); optional, older hierarchies omit it
  /** Spatial nodes reachable from `IfcProject` via canonical-parent edges — the set
   * `SpatialHierarchyBuilder` resolved `elementToStorey`'s tie-break against, read by
   * `EntityNode.containedIn()` so it cannot decide reachability for itself and answer a
   * different storey (#4314). Absent on legacy / non-parser hierarchies, and absence
   * means "no reachability information", never "nothing is reachable". */
  reachableSpatialNodes?: Set<number>;

  // Helper methods
  getStoreyElements(storeyId: number): number[];
  getStoreyByElevation(z: number): number | null;
  getContainingSpace(elementId: number): number | null;
  getPath(elementId: number): SpatialNode[]; // Project → ... → Element
}

/**
 * IFC STEP attribute value as extracted from a STEP argument list.
 *
 * WRITE-ONLY markers (never produced by extraction) let authoring code
 * pin the exact STEP token for a value whose type a bare JS primitive cannot
 * convey:
 *
 * - `{ literal: string }` (from `stepString`) writes quoted literal text even
 *   when it equals `$`, `*`, a reference or an enumeration (#9876).
 *
 * - `{ real: number }` forces a STEP REAL literal with a decimal point for
 *   whole numbers (`5.` not `5`), which typed measures like `IfcLengthMeasure`
 *   require. Plain `number` keeps the historical integer-when-whole behavior.
 *
 * - `{ typed: { type, value } }` forces a type-QUALIFIED value
 *   `IFC<TYPE>(<value>)` — required for a SELECT member that is a defined type
 *   (`IFCBOOLEAN(.T.)` in an `IfcTranslationalStiffnessSelect` slot) and for the
 *   `IfcValue` family (`IFCLABEL('x')`, `IFCLENGTHMEASURE(3.)`). `type` is the
 *   IFC type name (`'IfcBoolean'`, `'IfcLengthMeasure'`). It generalizes
 *   `{ real }` (`{ typed: { type: 'IfcReal', value: 450 } }`). The exporter also
 *   auto-qualifies unambiguous SELECT slots without a marker; this is the escape
 *   hatch for the ambiguous ones (a select with several REAL-backed members).
 *   An INTEGER beyond 2^53 is given as text (`value: '1234567890123456789'`),
 *   and its digits are written as they stand.
 */
export type IfcAttributeValue =
  | string
  | number
  | boolean
  | null
  | { real: number }
  | { literal: string }
  | { typed: { type: string; value: string | number | boolean | number[] } }
  | IfcAttributeValue[];

export interface IfcEntity {
  expressId: number;
  type: string;
  attributes: IfcAttributeValue[];
  /**
   * STEP token-kind side channel (#1799): indices into `attributes` whose
   * TOP-LEVEL source token was a bare enumeration (`.USERDEFINED.` — dotted in
   * the source, unquoted). The value representation is unchanged (an enum is
   * still stored as its dotted string), so existing consumers are unaffected;
   * this channel only records the token KIND, letting consumers distinguish a
   * bare enum from a quoted string that happens to look like one
   * (`'.USERDEFINED.'`) — mirroring the Rust parser's separate
   * `AttributeValue::String` / `AttributeValue::Enum` variants.
   *
   * Optional: absent when the entity has no bare-enum attributes, or when the
   * producer predates / does not track token kinds (hand-built entities,
   * mutation authoring). Nested tokens (inside lists or typed values) are not
   * tracked. Indices are in ascending order.
   */
  enumAttrIndices?: readonly number[];
}
