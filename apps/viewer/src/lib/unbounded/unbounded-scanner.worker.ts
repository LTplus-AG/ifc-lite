/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import initWasm from '@ifc-lite/wasm';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { signsOfLife, wrapBrowserDir } from './opfs-storage-host.js';
import { scanWithDuplicateReplay } from './unbounded-duplicate-replay.js';
import { type scanFile, scoutFile } from './unbounded-file-scan.js';
import { SCAN_CREDITS, scanTransfers, type ScanReply, type ScanRequest } from './unbounded-scan-protocol.js';
import { postWorkerMessage } from './worker-post.js';

function send(reply: ScanReply, transfers?: Transferable[]): void {
  postWorkerMessage(reply, transfers);
}

// The driver terminates this dedicated worker on completion, cancellation or error.
let state: 'idle' | 'scouting' | 'ready' | 'scanning' | 'done' = 'idle';
let wake: (() => void) | undefined;
let startReplay: (() => void) | undefined;
let credits = SCAN_CREDITS;

async function sendScan(scan: ReturnType<typeof scanFile>) {
  try {
    for (;;) {
      if (!credits) await new Promise<void>(resolve => { wake = resolve; });
      const next = await scan.next();
      if (next.done) return next.value;
      credits--;
      send(next.value, scanTransfers(next.value.batch));
    }
  } catch (error) {
    await scan.throw(error);
    throw error;
  }
}

async function handle(msg: ScanRequest): Promise<void> {
  if (msg.kind === 'credit') {
    if (state === 'scanning' && credits < SCAN_CREDITS) {
      credits++;
      wake?.();
      wake = undefined;
    }
    return;
  }
  if (msg.kind === 'replayReady' && startReplay) {
    startReplay();
    startReplay = undefined;
    return;
  }
  if (msg.kind === 'scout' && state === 'idle') {
    state = 'scouting';
    if (msg.wasmModule) await initWasm({ module_or_path: msg.wasmModule });
    else await initWasm();
    const scout = await scoutFile(msg.file);
    state = 'ready';
    send({ kind: 'scoutDone', scout }, scanTransfers(scout, scout.blocks));
    return;
  }
  if (msg.kind !== 'scanFull' || state !== 'ready') throw new Error('Invalid IFC scan request order');
  state = 'scanning';
  const { file, frame, directory } = msg;
  const alive = signsOfLife(limitMs => send({ kind: 'scanAlive', limitMs }));
  const result = await scanWithDuplicateReplay(file, frame,
    async () => {
      if (!directory) throw new Error('Missing IFC scan directory');
      alive();
      return wrapBrowserDir(directory, alive);
    }, sendScan, async () => {
      await new Promise<void>(resolve => {
        startReplay = resolve;
        send({ kind: 'scanReplay' });
      });
      credits = SCAN_CREDITS;
    }, undefined, alive);
  state = 'done';
  send({ kind: 'scanComplete', result }, scanTransfers(result, result.blocks));
}

self.onmessage = ({ data }: MessageEvent<ScanRequest>) => {
  void handle(data).catch(error => {
    state = 'done';
    send({ kind: 'error', error: error instanceof Error ? error.message : String(error),
      ...(error instanceof UnusableLengthUnitError ? { lengthUnitRefused: true } : {}) });
  });
};
