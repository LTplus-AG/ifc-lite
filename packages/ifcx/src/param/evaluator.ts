/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComposedNode } from '../types.js';

export interface EvaluationMesh {
  /** Bake child name within the occurrence. */
  name: string;
  /**
   * Flat XYZ in IFCX metres with Z up, in the local frame of the bake edge it replaces:
   * the occurrence frame unless that edge carries its own transform, which IFCX then
   * applies as it did to the stored mesh.
   */
  positions: Float64Array;
  /** Flat triplets of vertex indices. */
  indices: Uint32Array;
  /** An envelope the bake marks invisible, such as a clearance volume. */
  invisible?: boolean;
}

/** Per-load overrides: replacement child edges and the meshes their new nodes carry. */
export interface EvaluatedScene {
  edges: Map<ComposedNode, ReadonlyMap<string, ComposedNode>>;
  meshes: Map<ComposedNode, EvaluationMesh>;
}

/** What a file embeds for its parametric objects, each as the string the file stores. A reader finds a text by the
 * digest of its bytes, and trusts the documents and the meshes of a file the user opened. */
export interface EvaluationFile {
  /** Canonical definitions and data packages. */
  documents: readonly string[];
  /** Supplied meshes. */
  meshes: readonly string[];
}

export interface EvaluationRequest {
  /** The file the occurrence is in, the same object for every request of one parse. */
  file: EvaluationFile;
  /**
   * The occurrence and every node its `inherits` edges reach, as JSON by path, each `{attributes, inherits}` with what
   * the node states itself. Geometry and derived records are left out.
   */
  nodesJson: string;
  /** Canonical definition bytes, resolved and verified against the occurrence's pin. */
  definitionJson: string;
  definitionDigest: string;
  /** Stored input values keyed by input id, for an evaluator that does not read `nodesJson`. */
  valuesJson: string;
  profile: readonly string[];
  /** Local presentation context for the adapter. */
  occurrence: {
    expressId: number;
    node: Readonly<ComposedNode>;
    scene: ReadonlyMap<string, ComposedNode>;
  };
}

export type EvaluationResult =
  | {
      status: 'ok';
      sourceHash: string;
      /** Digest of the profile the evaluator used, when the adapter supplies it. */
      bakeProfileDigest?: string;
      records: Readonly<Record<string, unknown>>;
      /** An empty set can replace the bake with empty representations and no envelopes.
       * Input-only refreshes may omit both fields regardless of stamp language. */
      meshes: readonly EvaluationMesh[];
    }
  | { status: 'failed' | 'pending'; message: string; code?: string };

export interface Evaluator {
  /** The occurrences of one file come one after the other, in the order of their paths by UTF-16 code units. */
  evaluate(request: EvaluationRequest): Promise<EvaluationResult>;
  /** Called once no more requests of `file` follow. */
  release?(file: EvaluationFile): void;
}

export interface ParamDiagnostic {
  path: string;
  /**
   * The instance status this reader computed. An occurrence has at most one, and besides it at most one
   * with code `portShape` or `portDigest`, which concerns its stored ports only. An occurrence the
   * evaluator refreshed is current and has none. `unverified` was not evaluated here: its
   * stamps and digests match, or, when `code` is set, a check could not finish. With code
   * `outputDigest` it was evaluated, and the result differs from the stored geometry. `unresolved`
   * has a `code` when the stored bake could not be checked either.
   */
  status: 'stale' | 'unresolved' | 'invalid' | 'failed' | 'pending' | 'unverified';
  message: string;
  code?: string;
  /** The path of the node whose `inherits` edge is at fault, for a fault in such an edge. */
  node?: string;
  /** JSON Pointer of the member at fault within the derived record. */
  pointer?: string;
}
