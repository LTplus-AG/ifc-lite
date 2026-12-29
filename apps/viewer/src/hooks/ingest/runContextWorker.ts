/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBudgetLedger } from '@ifc-lite/renderer/core';
import { resolve as translate } from '@/i18n/registry';
import { isMissingWorkerScript, recoverMissingFile } from '@/lib/missing-file';
import { contextBudgetLedger } from '@/lib/site-context/context-budget-session';

interface OwnedContextWorker<Request, Reply> {
  onmessage: ((event: MessageEvent<Reply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  postMessage(request: Request): void;
  terminate(): void;
}
interface ContextWorkerOptions<Request, Reply, Result> {
  request: Request;
  signal: AbortSignal;
  inputBytes: number;
  createWorker(): OwnedContextWorker<Request, Reply>;
  readReply(reply: Reply): Result;
  errorMessage: string;
  cancelMessage: string;
  /** Shared production ledger by default; injected isolated ledger in tests. */
  ledger?: ContextBudgetLedger;
}

/**
 * Own one bounded context worker. Capacity is reserved before construction and
 * remains charged until termination succeeds. This limits concurrent owned
 * workers/transport allowances, not raw Rust/JS worker heap allocations.
 */
export async function runContextWorker<Request, Reply, Result>(options: ContextWorkerOptions<Request, Reply, Result>): Promise<Result> {
  const { signal } = options;
  const cancelled = (): unknown => signal.reason ?? new Error(options.cancelMessage);
  if (signal.aborted) throw cancelled();
  if (!Number.isSafeInteger(options.inputBytes) || options.inputBytes < 0) throw new RangeError('Context worker input bytes must be a nonnegative safe integer');
  const ledger = options.ledger ?? contextBudgetLedger;
  const result = ledger.tryReserve(ledger.generation, {
    inFlightBytes: Math.max(options.inputBytes, 16 * 1024 * 1024),
    decodedBytes: 0, gpuBytes: 0, textureBytes: 0, entityIds: 0,
  });
  if (!result.ok) throw new Error(`Context worker admission refused: ${result.reason}${'resource' in result ? ` (${result.resource})` : ''}`);
  const reservation = result.reservation;
  let worker: OwnedContextWorker<Request, Reply>;
  try { worker = options.createWorker(); }
  catch (error) { reservation.release(); throw error; }
  // Register the real owner before any events/postMessage. A failed terminate
  // remains retryable through the shared ledger rather than losing its handle.
  const adoption = reservation.adopt(() => worker.terminate());
  if (!adoption.ok) throw new Error(`Context worker adoption refused: ${adoption.reason}`);

  return new Promise<Result>((resolve, reject) => {
    let settled = false;
    const finish = (read: () => Result): void => {
      if (settled) return;
      settled = true;
      const failures: unknown[] = [];
      try {
        signal.removeEventListener('abort', abort);
        worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
      } catch (error) { failures.push(error); }
      try { reservation.release(); }
      catch (error) { failures.push(error); }
      if (failures.length) {
        reject(new AggregateError(failures, 'Context worker cleanup failed; unterminated workers remain charged'));
        return;
      }
      try { resolve(read()); }
      catch (error) { reject(error); }
    };
    const fail = (error: unknown): void => finish(() => { throw error; });
    const abort = (): void => fail(cancelled());
    try {
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => finish(() => options.readReply(data));
      worker.onerror = event => {
        if (!isMissingWorkerScript(event)) { fail(new Error(event.message || options.errorMessage)); return; }
        void recoverMissingFile({ shownByCaller: true });
        fail(new Error(`${options.errorMessage}: ${translate('viewerShell.missingFile.message')}`));
      };
      worker.onmessageerror = () => fail(new Error(`${options.errorMessage}: reply could not be decoded`));
      // Construction is injectable and may synchronously abort; don't post into
      // that stale owner or wait for an abort event that has already happened.
      if (signal.aborted) abort();
      else worker.postMessage(options.request);
    } catch (error) { fail(error); }
  });
}
