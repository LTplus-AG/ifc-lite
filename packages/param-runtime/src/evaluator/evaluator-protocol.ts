/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Evaluator } from '@ifc-lite/ifcx';

export type WorkerInput = Omit<Parameters<Evaluator['evaluate']>[0], 'occurrence'>;
export type WorkerResult = Awaited<ReturnType<Evaluator['evaluate']>>;

export type EvaluatorWorkerInbound =
  | { type: 'init' }
  | { type: 'evaluate'; id: number; input: WorkerInput };

export type EvaluatorWorkerOutbound =
  | { type: 'ready' }
  | { type: 'init-error'; message: string }
  | { type: 'result'; id: number; result: WorkerResult }
  | { type: 'error'; id: number; message: string };
