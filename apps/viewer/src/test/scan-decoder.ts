/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The decode worker, answering with one chunk of two classified points. Any other worker reports itself unavailable, which its callers handle. */
export class ScanDecoder extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private served = false;
  private readonly decodes: boolean;
  constructor(_url: string | URL, options?: WorkerOptions) { super(); this.decodes = options?.name === 'ifclite-pointcloud-decode'; }
  terminate(): void { /* nothing runs */ }
  postMessage({ kind, requestId }: { kind: string; requestId: number }): void {
    if (!this.decodes) {
      queueMicrotask(() => { const event = Object.assign(new Event('error'), { message: 'unavailable in node' }); this.onerror?.(event); this.dispatchEvent(event); });
      return;
    }
    const bbox = { min: [0, 0, 0], max: [1, 1, 1] };
    let reply: object;
    if (kind === 'open' || kind === 'reopen') {
      this.served = false;
      reply = { kind: 'opened', requestId, sourceId: 1, info: { totalPointCount: 2, bbox, hasColor: false, hasClassification: true, hasIntensity: false } };
    } else if (kind === 'next') {
      const chunk = this.served ? null : { positions: new Float32Array([0, 0, 0, 1, 1, 1]).buffer, classifications: new Uint8Array([2, 6]).buffer, pointCount: 2, normalState: 'absent', bbox };
      this.served = true;
      reply = { kind: 'chunk', requestId, sourceId: 1, chunk };
    } else return;
    queueMicrotask(() => {
      const event = Object.assign(new Event('message'), { data: reply }) as MessageEvent;
      this.onmessage?.(event);
      this.dispatchEvent(event);
    });
  }
}
