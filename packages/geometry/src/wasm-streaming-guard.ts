/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One WASM streaming operation at a time per GeometryProcessor module: the
 * streaming entry points share engine state, so a second stream must not start
 * while the first is still running.
 */
let activeWasmStreamingOperation: string | null = null;
/** The engine the active stream runs on. */
let activeWasmStreamingEngine: object | null = null;

export function acquireWasmStreamingOperation(operation: string, engine: object | null = null): () => void {
  if (activeWasmStreamingOperation) {
    throw new Error(
      `GeometryProcessor ${operation} cannot start while ${activeWasmStreamingOperation} is still running. ` +
      'Wait for the active stream to finish, or cancel it before starting another geometry operation.',
    );
  }
  activeWasmStreamingOperation = operation;
  activeWasmStreamingEngine = engine;
  return () => {
    if (activeWasmStreamingOperation === operation) {
      activeWasmStreamingOperation = null;
      activeWasmStreamingEngine = null;
    }
  };
}

/**
 * Refuse a synchronous load on the engine of a stream that has not finished: its
 * pre-pass would replace the caches and style finishes the stream still meshes
 * with (#15632). Another processor has its own engine and may load meanwhile. The
 * load cannot be interrupted, so there is nothing to release afterwards.
 */
export function assertNoWasmStreamOn(engine: object | null, operation: string): void {
  if (engine === null || engine !== activeWasmStreamingEngine) return;
  throw new Error(
    `GeometryProcessor ${operation} cannot start while ${activeWasmStreamingOperation} is still running on the same processor. ` +
    'Wait for the active stream to finish, cancel it, or use another GeometryProcessor.',
  );
}
