/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
  /** A string longer than its IFC type allows. */
  | 'stringLength';

/** Triangles of one IFCX node, in the frame of the element that shows them. */
export interface ExportMesh {
  /** Child name on the element, such as `Body` or `Clearance.installation`, which `parseBakedName` can read. */
  name: string;
  /** Name of the node that holds a mesh without a bake, when that is not the element. */
  part?: string;
  /** Equal for two uses of the same stored geometry at the same place in the element. */
  key: string;
  points: readonly (readonly number[])[];
  /** Flat triplets of zero-based point indices. */
  indices: readonly number[];
}

export interface ExportNode {
  path: string;
  /** Child name in its parent. */
  name: string;
  /** `bsi::ifc::class` code. */
  className: string;
  /** Place in the file, by the first node with this path. */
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

export interface ExportElement extends ExportNode {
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
  meshes: ExportMesh[];
  /** Envelope id to its kind, from the pinned definition. */
  envelopeKinds: ReadonlyMap<string, string>;
}

export interface ExportType {
  path: string;
  /** `bsi::ifc::class` code, that of an occurrence or of a type. */
  className: string;
  order: number;
  name: string;
  /** Article number of the catalog entry. */
  tag: string | undefined;
  attributes: StatedAttributes;
}

/** What an exporter of IFCX files writes: classes, places, checked geometry and stated attributes. */
export interface ExportScene {
  /** `undefined` for what the file does not state. */
  header: { id: string | undefined; author: string | undefined; timestamp: string | undefined };
  projectPath: string;
  /** Parents before children, siblings in the order in which their parent names them, not by their position in `data`. */
  spatial: ExportSpatialNode[];
  /** Hosts before what they host. Whoever writes them drops what a dropped element hosts. */
  elements: ExportElement[];
  types: ExportType[];
  issues: ExportIssue[];
}
