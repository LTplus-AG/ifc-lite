/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The worker pool packs parts that repeat into `event.instancedShards` and
 * leaves them out of `event.meshes`. An application that only knows
 * `event.meshes` loses them without a message (#16104). This watches the
 * batch events of one load where they leave the package and says so, once.
 *
 * It can only see whether the field was read. Reading it, which a copy such as
 * `{ ...event }` or `postMessage(event)` also does, does not prove that
 * anything was drawn, so the message never claims that parts are missing.
 */

import type { StreamingGeometryEvent } from './geometry-processor-events.js';

/**
 * How long after the last event the field may still be read: an application
 * may collect all events first, dispose the processor and draw them afterwards.
 */
export const PACKED_PARTS_GRACE_MS = 2_000;

type BatchEvent = Extract<StreamingGeometryEvent, { type: 'batch' }>;

/** Forward the events of one load unchanged; warn if it ends and nothing read its packed parts. */
export async function* watchPackedParts(
  events: AsyncIterable<StreamingGeometryEvent>,
): AsyncGenerator<StreamingGeometryEvent> {
  let packedParts = 0;
  let totalBefore = 0;
  let taken = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const take = () => {
    taken = true;
    clearTimeout(timer);
  };

  for await (const event of events) {
    if (event.type === 'batch') {
      const added = event.totalSoFar - totalBefore;
      totalBefore = event.totalSoFar;
      if (!taken && event.instancedShards?.length) {
        // `totalSoFar` counts every delivered part; what is neither a mesh nor a parametric item came packed.
        packedParts += added - event.meshes.length - (event.gpuParametricItems ?? 0);
        noticeRead(event, event.instancedShards, take);
      }
    } else if (event.type === 'complete' && packedParts > 0 && !taken) {
      // Before the event goes out: a consumer that stops at `complete` never asks for another one.
      timer = warnLater(untakenMessage(packedParts));
    }
    yield event;
  }
}

/** The timer holds the text and nothing of the model, and keeps no Node process alive. */
function warnLater(message: string): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => console.warn(message), PACKED_PARTS_GRACE_MS);
  const handle: unknown = timer; // a number in the browser, an object with `unref` in Node
  if (typeof handle === 'object' && handle !== null && 'unref' in handle && typeof handle.unref === 'function') handle.unref();
  return timer;
}

/**
 * Report the first read of the field. It stays an accessor over `value`: the
 * application may freeze or seal the event, and a read must not fail then.
 */
function noticeRead(event: BatchEvent, shards: ArrayBuffer[], onRead: () => void): void {
  let value: ArrayBuffer[] | undefined = shards;
  Object.defineProperty(event, 'instancedShards', {
    enumerable: true,
    configurable: true,
    get() { onRead(); return value; },
    set(next: ArrayBuffer[] | undefined) { if (Object.isFrozen(event)) throw new TypeError('instancedShards of a frozen event is read-only'); value = next; },
  });
}

function untakenMessage(parts: number): string {
  return `[@ifc-lite/geometry] ${parts} repeated part(s) of this model came packed in event.instancedShards, and nothing `
    + 'has read that field. They are not in event.meshes: an application that uses only event.meshes does not have them. '
    + 'Either get every part in event.meshes, with new GeometryProcessor({ enableInstancing: false }), '
    + 'or read event.instancedShards and draw them, with decodeInstancedShard() from @ifc-lite/geometry.';
}
