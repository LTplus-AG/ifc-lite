// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { interleave } from '../../test/race.js';
import { beginGeometryKernel } from './geometryEventSource.js';
import { createGeometryStreamScope } from './geometryStreamScope.js';
import { compactGeometryExpected } from '../../utils/compactGeometryLoad.js';

it('serializes private loads over budget while smaller pools can still start (#13916)', async t => {
  for (const [name, value] of Object.entries({
    Worker: class {},
    SharedArrayBuffer: undefined,
    navigator: { hardwareConcurrency: 16, deviceMemory: 2 },
  })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const kernel = beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: true });
  const first = createGeometryStreamScope(kernel, () => {});
  const second = createGeometryStreamScope(kernel, () => {});
  const large = 1024 ** 3;
  try {
    assert.equal(compactGeometryExpected('primary', large), false);
    assert.equal(first.admit(32 * 1024 ** 2, () => false), undefined);
    const admission = first.admit(large, () => false);
    assert.ok(admission);
    await admission;
    let entered = false;
    await interleave(
      () => {
        const waiting = second.admit(large, () => false);
        assert.ok(waiting);
        void waiting.then(() => { entered = true; });
      },
      () => assert.equal(entered, false),
      () => first.close(),
      () => assert.equal(entered, true),
    );
  } finally {
    await first.close();
    await second.close();
  }
});
