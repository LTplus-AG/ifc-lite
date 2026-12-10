/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '../geometry-extractor.js';
import type { IfcxParseOptions } from '../parse-result.js';
import type { ComposedNode } from '../types.js';

export interface EvaluationRequest {
  /** Canonical definition bytes, resolved and verified against the occurrence's pin. */
  definitionJson: string;
  definitionDigest: string;
  /** Stored input values keyed by input id. The worker applies definition defaults. */
  valuesJson: string;
  profile: readonly string[];
  /** Local presentation context for the adapter. The worker only needs the fields above. */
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
      records: Readonly<Record<string, unknown>>;
      /** Viewer-space meshes owned by this occurrence. An empty set can replace a baked body. */
      meshes: readonly MeshData[];
    }
  | { status: 'failed' | 'pending'; message: string; code?: string };

export interface Evaluator {
  evaluate(request: EvaluationRequest): Promise<EvaluationResult>;
}

export interface ParamDiagnostic {
  path: string;
  status: 'stale' | 'unresolved' | 'invalid' | 'failed' | 'pending';
  message: string;
  code?: string;
}

export interface InternalIfcxParseOptions extends IfcxParseOptions {
  evaluator?: Evaluator;
  onParamDiagnostic?: (diagnostic: ParamDiagnostic) => void;
}
