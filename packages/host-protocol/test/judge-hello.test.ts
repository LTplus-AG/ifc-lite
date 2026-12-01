/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The hello rules shared by the viewer and fakeViewer, and fakeViewer's addressing check. */

import { describe, expect, it } from 'vitest';
import { judgeHello, type HelloVerdict, type PortLike } from '../src/index.js';
import { fakeViewer } from '../src/testing/index.js';
import { schemaErrors } from './helpers.js';

const HELLO = { target: 'ifc-lite-viewer', type: 'hello', protocol: { major: 2, minor: 0 } };

describe('judgeHello', () => {
  it('refuses wants with an entry that is not a string, and drops unknown strings', () => {
    expect(judgeHello({ ...HELLO, wants: ['clash.run', 42] }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
    expect(judgeHello({ ...HELLO, wants: ['clash.run', 'from.a.newer.minor'] }, null)).toMatchObject({ ok: true, wants: ['clash.run'] });
  });

  it('refuses a sparse wants list: a hole is not a string, although every() would skip it', () => {
    const sparse = new Array<string>(2);
    sparse[0] = 'clash.run';
    expect(judgeHello({ ...HELLO, wants: sparse }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
    expect(judgeHello({ ...HELLO, wants: structuredClone(sparse) }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
  });

  it('refuses a protocol that is an array, even one carrying major and minor', () => {
    const protocol = Object.assign([], { major: 2, minor: 0 });
    expect(judgeHello({ ...HELLO, protocol }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
  });

  it('refuses an explicit null connectionId, and it does not replace the open connection', () => {
    expect(judgeHello({ ...HELLO, connectionId: null }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
    expect(judgeHello({ ...HELLO, connectionId: null }, { connectionId: 'open-1' })).toEqual({ ok: false, reason: 'malformed-hello' });
    expect(schemaErrors(2, 'host', { ...HELLO, connectionId: null })).not.toBeNull();
    expect(judgeHello(HELLO, { connectionId: 'open-1' })).toMatchObject({ ok: true, connectionId: null, replaces: true });
  });

  it('reads resume as true or a stream and number, and refuses any other shape, as the schema does (#12106)', () => {
    expect(judgeHello({ ...HELLO, resume: true }, null)).toMatchObject({ ok: true, resume: true });
    expect(judgeHello({ ...HELLO, resume: { stream: 's1', seq: 0 } }, null)).toMatchObject({ ok: true, resume: { stream: 's1', seq: 0 } });
    expect(judgeHello(HELLO, null)).toMatchObject({ ok: true, resume: null });
    expect(schemaErrors(2, 'host', { ...HELLO, resume: { stream: 's1', seq: 3 } })).toBeNull();
    for (const resume of [false, null, 1, 'yes', {}, { stream: '', seq: 1 }, { stream: 's', seq: -1 }, { stream: 's', seq: 1.5 }, { stream: 's' }, { seq: 1 }, { stream: 'x'.repeat(129), seq: 1 }]) {
      expect(judgeHello({ ...HELLO, resume }, null), JSON.stringify(resume)).toEqual({ ok: false, reason: 'malformed-hello' });
      expect(schemaErrors(2, 'host', { ...HELLO, resume }), JSON.stringify(resume)).not.toBeNull();
    }
  });

  it('a verdict in the 2.0 shape (no resume) is still a HelloVerdict, and reads as not asking', () => {
    // Compile-time: `resume` is optional on the ok branch, so a verdict a 2.0 consumer builds still type-checks.
    const older: HelloVerdict = { ok: true, protocol: { major: 2, minor: 0 }, wants: null, connectionId: null, replaces: false };
    expect(older.ok && (older.resume ?? null)).toBeNull();
  });

  it('the viewer\'s stream and event numbers validate where the host asked for them (#12106)', () => {
    expect(schemaErrors(2, 'viewer', { type: 'hello', protocol: { major: 2, minor: 1 }, capabilities: ['connection.resume'], clashRuns: 'on-submit', stream: 's1' })).toBeNull();
    expect(schemaErrors(2, 'viewer', { type: 'start-view', payload: { state: 'dropped' }, seq: 1 })).toBeNull();
    expect(schemaErrors(2, 'viewer', { type: 'start-view', payload: { state: 'dropped' }, seq: 0 })).not.toBeNull();
    expect(schemaErrors(2, 'viewer', { type: 'start-view', payload: { state: 'dropped' } })).toBeNull();
  });

  it('counts a connectionId in code points, as the schema does: 128 emoji pass both, 129 neither', () => {
    const ok = '\u{1F600}'.repeat(128);
    const long = '\u{1F600}'.repeat(129);
    expect(judgeHello({ ...HELLO, connectionId: ok }, null)).toMatchObject({ ok: true, connectionId: ok });
    expect(schemaErrors(2, 'host', { ...HELLO, connectionId: ok })).toBeNull();
    expect(judgeHello({ ...HELLO, connectionId: long }, null)).toEqual({ ok: false, reason: 'malformed-hello' });
    expect(schemaErrors(2, 'host', { ...HELLO, connectionId: long })).not.toBeNull();
  });
});

describe('fakeViewer', () => {
  it('ignores a hello addressed to another target, as the viewer does', async () => {
    const viewer = fakeViewer();
    const channel = new MessageChannel() as unknown as { port1: PortLike; port2: PortLike };
    const heard: unknown[] = [];
    channel.port1.onmessage = ({ data }) => { heard.push(data); };
    viewer.window.postMessage({ ...HELLO, target: 'another-viewer' }, viewer.origin, [channel.port2]);
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([]);
    expect(viewer.connected).toBe(false);
    channel.port1.close();
  });
});
