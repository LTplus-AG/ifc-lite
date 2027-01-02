/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ValueKind } from './expression-type.js';
import type { Matrix } from './matrix.js';

/** Something the export leaves out or changes. Nothing is left out without one of these. */
export interface ExportIssue {
  /** Path of the IFCX node it is about. */
  path: string;
  code: ExportIssueCode;
  message: string;
  /**
   * `dropped`: the node is not in the output. `loss`: the node is there, without what the message names or with
   * something else. `notice`: all of it is there, and the message says what a reader should know.
   */
  effect: 'dropped' | 'loss' | 'notice';
}

export type ExportIssueCode =
  /** No class, or one that is no element, site, building, storey or project, or is an opening or another feature. */
  | 'unsupportedClass'
  /** The node hangs under no written node, or under one that was dropped. */
  | 'notInProject'
  /** The node is already written below another parent. */
  | 'sharedNode'
  /** The class is not in the target schema, or has no type entity there. */
  | 'classNotInSchema'
  /** The occurrence's type was not written. */
  | 'typeNotWritten'
  /** Stored geometry and current values can disagree, or were never brought together. */
  | 'instanceStatus'
  /** The pinned definition is not in the file, so its defaults, units and envelope kinds are unknown. */
  | 'unresolvedDefinition'
  /** Stored geometry does not match its digest, or could not be checked. */
  | 'geometryNotVerified'
  /** Geometry with no place in the output. */
  | 'geometryNotWritten'
  /** Geometry that is written as the stored triangles, where the export was asked for solids. */
  | 'storedGeometry'
  /** Colours, georeferencing, edges that lead nowhere and other content with no row in the mapping. */
  | 'notMapped'
  /** A transform that is no rotation, mirror and translation. */
  | 'placement'
  /** An attribute that may not be set, is not in the schema or has a value of the wrong kind. */
  | 'attribute'
  /** A value the target enumeration lacks, or `USERDEFINED` without its text. */
  | 'enumeration'
  /** A class or value that the target schema deprecates, written as it is or as the one that replaces it. */
  | 'deprecated'
  /** A value without an IFC type, two values of one name, or a standard property that does not take the value. */
  | 'value'
  /** A port that is not written. */
  | 'port'
  /** An occurrence that the file puts in no storey, written in the one that the message names. */
  | 'noStorey'
  /** A string longer than its IFC type allows. */
  | 'stringLength';

/** A closed curve in the plane of a profile, counter-clockwise. */
export type ExportOutline =
  | { kind: 'polygon'; points: readonly (readonly [number, number])[] }
  /** `start` is a point on the circle. */
  | { kind: 'circle'; center: readonly [number, number]; start: readonly [number, number]; radius: number };

/** A solid in the frame of the element. Its first outline is the outer one, and a second one is a hole in it. */
export type ExportSolid = {
  /** Where the plane of the profile lies: rotation and translation. */
  matrix: Matrix;
  outlines: readonly ExportOutline[];
} & (
  /** Along z. */
  | { kind: 'extrusion'; depth: number }
  /** Around y by the right-hand rule, in radians, `2 * Math.PI` at most. */
  | { kind: 'revolution'; angle: number }
);

/** Triangles of one IFCX node, in the frame of the element that shows them. */
export interface ExportMesh {
  /** Child name on the element, such as `Body` or `Clearance.installation`, which `parseBakedName` can read. */
  name: string;
  /** Name of the node that holds a mesh without a bake, when that is not the element. */
  part?: string;
  /** The node that holds the triangles. */
  path: string;
  /** Path of the material node it is made of. */
  material?: string;
  /**
   * Whether its solids have a material of their own, so not that of the element. It is `possible` when a child that is
   * merged into the definition can bring one. Without `material` the file does not name it.
   */
  ownMaterial?: 'stated' | 'possible';
  /** Equal for two uses of the same stored geometry at the same place in the element. */
  key: string;
  points: readonly (readonly number[])[];
  /** Flat triplets of zero-based point indices. */
  indices: readonly number[];
  /** The same geometry as evaluated solids. All meshes of a representation have them, or none. */
  solids?: readonly ExportSolid[];
}

export interface ExportNode {
  path: string;
  /** Child name in its parent. */
  name: string;
  /** `bsi::ifc::class` code. */
  className: string;
  /**
   * Place in the tree, which its `spatial` or `elements` list follows.
   * @deprecated Use the order of the list. The next major release removes this member.
   */
  order: number;
  /**
   * Row-vector transform relative to the host, else to the spatial node, else to the origin. `undefined` when a
   * stored transform cannot be read.
   */
  matrix: Matrix | undefined;
}

export interface ExportSpatialNode extends ExportNode {
  /** `undefined` under the project. */
  parent: ExportSpatialNode | undefined;
  /** The z of the stored translation, `undefined` when the file states no transform. */
  elevation: number | undefined;
}

/** What a node says about IFC attributes in `ifcxparam::ifc`. */
export type StatedAttributes = Readonly<Record<string, unknown>>;

/** A property of a standard set, and the input or property of the definition that names it. */
export interface StandardProperty {
  source: string;
  set: string;
  name: string;
}

/** One value of a type or an instance. */
export interface ExportValue {
  /** Input id or property key. */
  source: string;
  /** `reference` is the code of a material, or the definition in a slot. */
  kind: ValueKind | 'reference';
  /** In SI. */
  value: string | number | boolean;
  /** Which bound or axis the input is, for an input that says so. */
  part?: string;
  /** Names of the property outside the standard sets. */
  names: string[];
  standard: StandardProperty[];
}

export interface ExportAccessory {
  id: string;
  articleNumber: string | undefined;
  gtin: string | undefined;
  /** Language tag and text, sorted. */
  text: [string, string][];
}

export interface ExportCatalog extends Omit<ExportAccessory, 'id'>,
  Record<'manufacturer' | 'uri' | 'gln' | 'status' | 'successor' | 'validFrom' | 'validTo', string | undefined> {
  disclaimer: [string, string][];
  accessories: ExportAccessory[];
}

export interface ExportClassification {
  /** Place in the list of the node. */
  index: number;
  system: string;
  version: string | undefined;
  code: string;
  uri: string | undefined;
}

export interface ExportPort extends Partial<Record<'system' | 'code' | 'nominalSize' | 'voltageType', string>>,
  Partial<Record<'size' | 'height' | 'voltage' | 'phases' | 'crossSection', number>> {
  id: string;
  /** In the frame of the element, with the axis out of it. */
  frame: Record<'origin' | 'axis' | 'refDirection', readonly number[]>;
  domain: string;
  flow: string;
  connectionTypes: string[];
}

export interface ExportMaterial {
  path: string;
  code: string | undefined;
  uri: string | undefined;
}

/** What a type and an element have in common as products. */
export interface ExportProduct {
  values: ExportValue[];
  /** The pinned definition, for a type and for an instance without one. */
  library: { definition: string; digest: string; uri: string | undefined } | undefined;
  /** Path of the material node that its own `material` edge names. */
  material: string | undefined;
}

export interface ExportElement extends ExportNode, ExportProduct {
  /** Why the element may not be written, if it may not. What it hosts goes with it. */
  fault: Pick<ExportIssue, 'code' | 'message'> | undefined;
  /** The element it is a part of or hosted by. */
  host: ExportElement | undefined;
  /** The nearest spatial node above it, `undefined` under the project. */
  spatial: ExportSpatialNode | undefined;
  /** Made by the host's definition. Such an element is part of the host, where another child is hosted by it. */
  generated: boolean;
  /** Its geometry comes from a stored bake alone. */
  parametric: boolean;
  typePath: string | undefined;
  attributes: StatedAttributes;
  ports: ExportPort[];
  meshes: ExportMesh[];
  /** Envelope id to its kind, from the pinned definition. */
  envelopeKinds: ReadonlyMap<string, string>;
}

export interface ExportType extends ExportProduct {
  path: string;
  /** Why the type may not be written, if it may not. Its occurrences go with it. */
  fault: Pick<ExportIssue, 'code' | 'message'> | undefined;
  /** `bsi::ifc::class` code, that of an occurrence or of a type. */
  className: string;
  /**
   * Place in the `types` list.
   * @deprecated Use the order of the list. The next major release removes this member.
   */
  order: number;
  name: string;
  /**
   * Article number of the catalog entry.
   * @deprecated Use `catalog.articleNumber`. The next major release removes this member.
   */
  tag: string | undefined;
  /** Row of the catalog. */
  row: string | undefined;
  catalog: ExportCatalog;
  classifications: ExportClassification[];
  attributes: StatedAttributes;
}

/** What an exporter of IFCX files writes: classes, places, checked geometry and stated attributes. */
export interface ExportScene {
  /** `undefined` for what the file does not state. */
  header: { id: string | undefined; author: string | undefined; timestamp: string | undefined };
  projectPath: string;
  /** Parents before children, siblings by child name in code point order. */
  spatial: ExportSpatialNode[];
  /** Hosts before what they host. Whoever writes them drops what a dropped element hosts. */
  elements: ExportElement[];
  types: ExportType[];
  /** Every material node by path, also one that nothing uses. */
  materials: ReadonlyMap<string, ExportMaterial>;
  issues: ExportIssue[];
}
