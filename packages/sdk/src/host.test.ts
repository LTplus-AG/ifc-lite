/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi } from 'vitest';
import { BimHost } from './host.js';
import { dispatchToBackend } from './types.js';
import type { BimBackend, SdkRequest } from './types.js';

/**
 * Minimal mock backend: a real `query` namespace object plus a `subscribe`
 * stub. `dispatchToBackend`/`BimHost` only ever route through `hasOwnProperty`
 * lookups on `backend` and on the resolved namespace object, so this is
 * enough to exercise the dispatch gate without pulling in a full BimBackend.
 */
function createMockBackend() {
  const entities = vi.fn((..._args: unknown[]) => ['entity-1', 'entity-2']);
  const query = { entities };
  const backend = {
    query,
    subscribe: vi.fn(() => () => {}),
  } as unknown as BimBackend;
  return { backend, query };
}

describe('dispatchToBackend', () => {
  it('dispatches to an own method on the namespace', () => {
    const { backend, query } = createMockBackend();

    const result = dispatchToBackend(backend, 'query', 'entities', ['model-1']);

    expect(result).toEqual(['entity-1', 'entity-2']);
    expect(query.entities).toHaveBeenCalledWith('model-1');
  });

  it('treats missing or null args as an empty argument list', () => {
    const { backend, query } = createMockBackend();
    const host = new BimHost(backend);

    expect(dispatchToBackend(backend, 'query', 'entities', undefined as unknown as unknown[])).toEqual([
      'entity-1',
      'entity-2',
    ]);
    expect(dispatchToBackend(backend, 'query', 'entities', null as unknown as unknown[])).toEqual([
      'entity-1',
      'entity-2',
    ]);
    expect(
      host.dispatch({ id: 'req-no-args', namespace: 'query', method: 'entities' } as unknown as SdkRequest),
    ).toEqual({ id: 'req-no-args', result: ['entity-1', 'entity-2'] });
    expect(query.entities).toHaveBeenCalledTimes(3);
    expect(query.entities).toHaveBeenNthCalledWith(1);
    expect(query.entities).toHaveBeenNthCalledWith(2);
    expect(query.entities).toHaveBeenNthCalledWith(3);
  });

  it('rejects an unknown namespace', () => {
    const { backend } = createMockBackend();

    expect(() => dispatchToBackend(backend, 'nope', 'entities', [])).toThrow(
      "Unknown namespace 'nope'",
    );
  });

  // Security-critical, and the case the `hasOwnProperty` namespace gate
  // actually exists for. An absent namespace like 'nope' is rejected by `in`
  // too, so it does not pin the gate. '__proto__' does: `'__proto__' in
  // backendObj` is true, `backendObj['__proto__']` is Object.prototype (a
  // non-null object, so it clears the typeof gate), and the method gate then
  // finds `toString` as an *own* property of Object.prototype -- meaning a
  // relaxed gate would invoke it.
  it("rejects the inherited namespace '__proto__' instead of resolving Object.prototype", () => {
    const { backend } = createMockBackend();

    expect(() => dispatchToBackend(backend, '__proto__', 'toString', [])).toThrow(
      "Unknown namespace '__proto__'",
    );
  });

  // Security-critical: namespace/method come straight off the wire (see the
  // doc comment on dispatchToBackend). A member inherited from
  // Object.prototype must never be reachable through the dispatch gate --
  // that would let a caller invoke `toString`/`constructor`/etc. on an
  // internal namespace object. This is exactly what changing the
  // `Object.prototype.hasOwnProperty.call(ns, method)` check to `method in
  // ns` would break: `in` walks the prototype chain, so it can't tell an
  // own method from an inherited one.
  it('rejects an inherited method ("toString") instead of dispatching to it', () => {
    const { backend } = createMockBackend();

    expect(() => dispatchToBackend(backend, 'query', 'toString', [])).toThrow(
      "Unknown method 'query.toString'",
    );
  });

  it('rejects an inherited method ("constructor") instead of dispatching to it', () => {
    const { backend } = createMockBackend();

    expect(() => dispatchToBackend(backend, 'query', 'constructor', [])).toThrow(
      "Unknown method 'query.constructor'",
    );
  });
});

describe('BimHost.dispatch', () => {
  it('routes an SdkRequest for an own method to the backend and wraps the result', () => {
    const { backend, query } = createMockBackend();
    const host = new BimHost(backend);

    const response = host.dispatch({
      id: 'req-1',
      namespace: 'query',
      method: 'entities',
      args: ['model-1'],
    });

    expect(response).toEqual({ id: 'req-1', result: ['entity-1', 'entity-2'] });
    expect(query.entities).toHaveBeenCalledWith('model-1');
  });

  it('rejects a request for an inherited method and returns an error response, not a call', () => {
    const { backend, query } = createMockBackend();
    const host = new BimHost(backend);

    const response = host.dispatch({
      id: 'req-2',
      namespace: 'query',
      method: 'toString',
      args: [],
    });

    expect(response.id).toBe('req-2');
    expect(response.result).toBeUndefined();
    expect(response.error?.message).toBe("Unknown method 'query.toString'");
    // The mocked own method must never have been touched by this request.
    expect(query.entities).not.toHaveBeenCalled();
  });
});
