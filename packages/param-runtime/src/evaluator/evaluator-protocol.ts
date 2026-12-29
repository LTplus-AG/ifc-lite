/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EvaluationFile, EvaluationRequest, EvaluationResult } from '@ifc-lite/ifcx';

export interface WorkerInput extends Pick<EvaluationRequest, 'definitionDigest' | 'nodesJson' | 'profile'> {
  /** The node path of the occurrence. */
  path: string;
}
export type WorkerResult = EvaluationResult;

export type EvaluatorWorkerInbound =
  | { type: 'init' }
  /** `open` holds what the file embeds, with each request of `file` until this worker answers one with a result. */
  | { type: 'evaluate'; id: number; file: number; open?: EvaluationFile; input: WorkerInput }
  | { type: 'release'; file: number };

export type EvaluatorWorkerOutbound =
  | { type: 'ready' }
  | { type: 'init-error'; message: string }
  | { type: 'result'; id: number; result: WorkerResult }
  | { type: 'error'; id: number; message: string };
