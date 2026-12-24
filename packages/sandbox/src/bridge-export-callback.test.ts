/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A script cannot hand `bim.export.ifc` a callback: the bridge copies the options
 * out of the sandbox as data, and a function is no data. So `onWarnings` of a
 * script never reaches the host, and its log is where the warnings go (#14672).
 */

import { expect, it } from 'vitest';
import { createBimContext } from '@ifc-lite/sdk';
import { createSandbox } from './sandbox.js';

const WARNINGS = ['first value lost', 'second value lost'];

/** Runs `script` against an export that reports `WARNINGS`, and keeps the options that reach the host. */
async function run(script: string) {
  const received: Record<string, unknown>[] = [];
  const ifc = (_refs: unknown, options: Record<string, unknown>) => {
    received.push(options);
    if (typeof options.onWarnings === 'function') options.onWarnings(WARNINGS);
    return 'ISO-10303-21;';
  };
  const sandbox = await createSandbox(createBimContext({ backend: { export: { ifc } } as never }), { permissions: { export: true } });
  try {
    return { ...await sandbox.eval(script, { typescript: false }), received };
  } finally {
    sandbox.dispose();
  }
}

it('does not call the onWarnings of a script, and logs each warning once', async () => {
  const { value, logs, received } = await run(`
    const calls = [];
    bim.export.ifc(undefined, { schema: 'IFC4', onWarnings: list => calls.push(list) });
    calls.length;`);

  expect(value).toBe(0);
  expect(received).toHaveLength(1);
  expect(received[0].schema).toBe('IFC4');
  const log = logs.map(({ level, args }) => `${level}: ${args.join(' ')}`).join('\n');
  for (const warning of WARNINGS) expect(log.split(warning)).toHaveLength(2);
});

it('drops every function in the options before the host sees them', async () => {
  const { received } = await run("bim.export.ifc(undefined, { filename: undefined, other: () => 1, nested: { call() {} } });");

  expect(received[0]).not.toHaveProperty('other');
  expect(received[0].nested).toEqual({});
});
