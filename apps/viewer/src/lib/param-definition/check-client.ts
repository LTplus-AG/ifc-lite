/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The editor's side of the check worker, which checks the newest text only. */

import { createLatestWorker, type LatestWorkerLike } from '@/lib/workers/latest-worker';
import type { DefinitionCheck } from './check.js';
import type { DefinitionWorkerRequest, DefinitionWorkerResponse } from './definition-check-protocol.js';

export type DefinitionWorkerLike = LatestWorkerLike<DefinitionWorkerRequest, DefinitionWorkerResponse>;

export interface DefinitionChecker {
  /** `null` when a newer request replaced this one, or the checker was disposed. Rejects when the check could not run. */
  check(text: string, documents: readonly string[]): Promise<DefinitionCheck | null>;
  dispose(): void;
}

/** Includes the first download of the wasm. The evaluator's own watchdogs end normal work well before. */
const TIMEOUT_MS = 60_000;

const createWorker = (): DefinitionWorkerLike =>
  new Worker(new URL('./definition-check.worker.ts', import.meta.url), { type: 'module' });

export function createDefinitionChecker(
  { create = createWorker, timeoutMs = TIMEOUT_MS }: { create?: () => DefinitionWorkerLike; timeoutMs?: number } = {},
): DefinitionChecker {
  const worker = createLatestWorker<Pick<DefinitionWorkerRequest, 'text' | 'documents'>, DefinitionCheck, DefinitionWorkerRequest, { id: number; check: DefinitionCheck }>({
    create, timeoutMs, name: 'The definition check',
    request: ({ text, documents }, id) => ({ id, text, documents }),
    result: ({ check }) => check,
  });
  return { check: (text, documents) => worker.run({ text, documents }), dispose: worker.dispose };
}
