/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `defaultWindow` returns a forwarding wrapper over the global event target,
 * not `globalThis` itself: listeners still reach the global target, bound to it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultWindow, type WindowMessage } from '../src/transport.js';

afterEach(() => { vi.unstubAllGlobals(); });

describe('defaultWindow (#13375)', () => {
  it('returns null when the global scope has no event-target methods', () => {
    vi.stubGlobal('addEventListener', undefined);
    vi.stubGlobal('removeEventListener', undefined);
    expect(defaultWindow()).toBeNull();
  });

  it('forwards add and remove to the global listener methods with the global receiver', () => {
    const calls: Array<{ op: 'add' | 'remove'; type: string; listener: unknown; receiver: unknown }> = [];
    vi.stubGlobal('addEventListener', function (this: unknown, type: string, listener: unknown) {
      calls.push({ op: 'add', type, listener, receiver: this });
    });
    vi.stubGlobal('removeEventListener', function (this: unknown, type: string, listener: unknown) {
      calls.push({ op: 'remove', type, listener, receiver: this });
    });
    const source = defaultWindow();
    expect(source).not.toBeNull();
    expect(source).not.toBe(globalThis);
    const listener = (_event: WindowMessage) => {};
    source?.addEventListener('message', listener);
    source?.removeEventListener('message', listener);
    expect(calls).toEqual([
      { op: 'add', type: 'message', listener, receiver: globalThis },
      { op: 'remove', type: 'message', listener, receiver: globalThis },
    ]);
  });

  it('delivers dispatched messages through a real global EventTarget', () => {
    const target = new EventTarget();
    vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
    vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
    const source = defaultWindow();
    const seen: unknown[] = [];
    const listener = (event: WindowMessage) => { seen.push(event.data); };
    source?.addEventListener('message', listener);
    target.dispatchEvent(new MessageEvent('message', { data: 'first' }));
    source?.removeEventListener('message', listener);
    target.dispatchEvent(new MessageEvent('message', { data: 'second' }));
    expect(seen).toEqual(['first']);
  });
});
