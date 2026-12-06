/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BlockedSourceTransfer } from '@ifc-lite/geometry';
import { createStreamingFileOocSession } from './streamingFileOoc.js';

function makeBlockedTransfer(text: string): BlockedSourceTransfer {
  const bytes = new TextEncoder().encode(text);
  const sab = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sab).set(bytes);
  const idxSab = new SharedArrayBuffer(8);
  new Uint32Array(idxSab).set([0, bytes.byteLength]);
  const maskSab = new SharedArrayBuffer(1);
  new Uint8Array(maskSab).set([1]);
  return {
    kind: 'blocked',
    blocks: new Uint8Array(sab),
    index: new Uint32Array(idxSab),
    storedMask: new Uint8Array(maskSab),
    blockSize: 65536,
    totalLength: bytes.byteLength,
    contentKey: 'hash-abc',
  };
}

describe('createStreamingFileOocSession', () => {
  it('stays inactive when active=false', async () => {
    const session = createStreamingFileOocSession(false);
    assert.equal(session.active, false);
    assert.equal(session.isParserPending(), false);
    assert.equal(session.bindPlacementIdentity(() => {}, () => false), null);
    const ab = new Uint8Array([1, 2, 3]).buffer;
    const out = await session.resolveMainThreadSource(ab, new File([], 'a.ifc'));
    assert.equal(out, ab);
  });

  it('resolves placement identity, starts parser once on blocked handoff, and wraps blocked main-thread source', async () => {
    const session = createStreamingFileOocSession(true);
    const published: string[] = [];
    const identityPromise = session.bindPlacementIdentity((id) => published.push(id), () => false);
    assert.notEqual(identityPromise, null);
    assert.equal(session.isParserPending(), true);

    let starts = 0;
    const blocked = makeBlockedTransfer('ISO-10303-21;');
    session.onBlockedSource(blocked, 'sha256:123', async () => 'fallback', () => {
      session.markParserStarted();
      starts++;
    });

    assert.equal(starts, 1);
    assert.equal(session.isParserPending(), false);
    assert.equal(session.getBlockedSource(), blocked);
    assert.equal(await identityPromise, 'sha256:123');
    assert.deepEqual(published, ['sha256:123']);

    // Fallback after blocked handoff is a no-op.
    session.onFallbackToDirectFile(async () => 'unused', () => { starts++; });
    assert.equal(starts, 1);

    const src = await session.resolveMainThreadSource(new ArrayBuffer(0), new File([], 'a.ifc'));
    assert.equal(src instanceof ArrayBuffer, false);
  });

  it('launches direct-file fallback parser and identity if geometry never calls onBlockedSource', async () => {
    const session = createStreamingFileOocSession(true);
    const published: string[] = [];
    const identityPromise = session.bindPlacementIdentity((id) => published.push(id), () => false);

    let starts = 0;
    session.onFallbackToDirectFile(async () => 'direct-sha', () => {
      session.markParserStarted();
      starts++;
    });

    assert.equal(starts, 1);
    assert.equal(session.isParserPending(), false);
    assert.equal(await identityPromise, 'direct-sha');
    assert.deepEqual(published, ['direct-sha']);

    const file = new File([new Uint8Array([65, 66, 67])], 'big.ifc');
    const src = await session.resolveMainThreadSource(new ArrayBuffer(0), file);
    assert.equal(src instanceof ArrayBuffer, true);
    assert.deepEqual(Array.from(new Uint8Array(src as ArrayBuffer)), [65, 66, 67]);
  });

  it('settles unlaunched parser and suppresses stale identity publication on cleanup', async () => {
    const session = createStreamingFileOocSession(true);
    const published: string[] = [];
    const identityPromise = session.bindPlacementIdentity((id) => published.push(id), () => true);

    let settled = 0;
    session.cleanup(() => { settled++; });
    assert.equal(settled, 1);
    assert.equal(session.isParserPending(), false);
    assert.equal(await identityPromise, undefined);
    assert.deepEqual(published, []);

    // Repeated cleanup does not double-settle.
    session.cleanup(() => { settled++; });
    assert.equal(settled, 1);
  });
});
