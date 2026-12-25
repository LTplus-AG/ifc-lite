/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterAll, expect, it, vi } from 'vitest';

// A browser's TextDecoder refuses a view on shared memory; Node's accepts one.
// `safeUtf8Decode` probes that once, so this is in place before the imports.
const NodeTextDecoder = vi.hoisted(() => {
  const Original = globalThis.TextDecoder;
  globalThis.TextDecoder = class extends Original {
    override decode(...args: Parameters<InstanceType<typeof Original>['decode']>): string {
      const input = args[0];
      const buffer = ArrayBuffer.isView(input) ? input.buffer : input;
      if (buffer instanceof SharedArrayBuffer) {
        throw new TypeError("Failed to execute 'decode' on 'TextDecoder': The provided ArrayBufferView value must not be shared.");
      }
      return super.decode(...args);
    }
  };
  return Original;
});

import { IfcParser } from './index.js';

afterAll(() => {
  globalThis.TextDecoder = NodeTextDecoder;
  vi.restoreAllMocks();
});

it('loads a file with a refused record from shared memory, as a browser does (#14546)', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const bytes = new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'Good',$,$,$,$,$,$);
#11=IFCWALL('0aBcDeFgHiJkLmNoPqRsT2',$,'Wide',$,$,$,$,$,$${',$'.repeat(260)});
ENDSEC;\nEND-ISO-10303-21;\n`);
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
  shared.set(bytes);
  expect(() => new TextDecoder().decode(shared)).toThrow('must not be shared');

  // The parse worker hands its shared buffer over under the ArrayBuffer type.
  const store = await new IfcParser().parseColumnar(shared.buffer as unknown as ArrayBuffer, { disableWorkerScan: true });
  expect(store.entities.getName(10)).toBe('Good');
  expect(store.entities.getTypeName(11)).toBe('Unknown');
  const refusals = errors.mock.calls.map((call) => call.map(String).join(' '))
    .filter((message) => message.includes('#11: record holds more than 256 attributes'));
  expect(refusals).toHaveLength(1);
});
