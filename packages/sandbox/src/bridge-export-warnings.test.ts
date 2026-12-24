/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A script gets the warnings of its export in its own log: it cannot pass a callback out of the sandbox (#14672). */

import { describe, expect, it } from 'vitest';
import { createBimContext } from '@ifc-lite/sdk';
import { createSandbox } from './sandbox.js';

async function run(script: string, warnings: readonly string[]) {
  const seen: unknown[] = [];
  const ifc = (refs: unknown, options: { schema?: string; onWarnings?: (warnings: readonly string[]) => void }) => {
    seen.push([refs, options.schema]);
    if (warnings.length > 0) options.onWarnings?.(warnings);
    return 'ISO-10303-21;';
  };
  const sandbox = await createSandbox(createBimContext({ backend: { export: { ifc } } as never }), { permissions: { export: true } });
  try {
    return { result: await sandbox.eval(script), seen };
  } finally {
    sandbox.dispose();
  }
}

describe('warnings of bim.export.ifc in a script', () => {
  it('are logged between what the script itself logs', async () => {
    const { result, seen } = await run(
      "console.log('before'); const file = bim.export.ifc(undefined, { schema: 'IFC4' }); console.log('after'); file;", ['unit lost']);
    expect(result.value).toBe('ISO-10303-21;');
    expect(result.logs.map(({ level, args }) => [level, args])).toEqual([['log', ['before']], ['warn', ['unit lost']], ['log', ['after']]]);
    expect(seen).toEqual([[undefined, 'IFC4']]);
  });

  it('count toward the budget of the log', async () => {
    const { result } = await run('bim.export.ifc();', Array.from({ length: 1005 }, (_, index) => `warning ${index}`));
    expect(result.logs).toHaveLength(1001);
    expect(result.logs.at(-1)!.args).toEqual(['[log output truncated: limit reached]']);
  });
});
