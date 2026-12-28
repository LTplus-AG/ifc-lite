/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Script nodes of several hosts share one sandbox. The export warnings of each
 * script go to the host that ran it, and to no other (#14672). The sandbox is
 * the real one; the export only reports a warning that names its caller.
 */

import { describe, expect, it } from 'vitest';
import type { ExportStepOptions } from '@ifc-lite/sdk';
import type { Ctx } from './host.js';
import { scriptNode } from './script-node.js';
import { createFakeBim } from './__tests__/fake-backend.js';

function setup() {
  const { bim } = createFakeBim();
  Object.defineProperty(bim, 'export', { value: {
    ifc(_entities: unknown, options: ExportStepOptions) {
      options.onWarnings?.([`lost in ${options.filename}`]);
      return 'ISO-10303-21;';
    },
  } });
  /** One Flow run that exports as `name`; without `got` its host does not ask for warnings. */
  const run = (name: string, got?: string[], after = '1') => {
    const log: string[] = [];
    const ctx: Ctx = {
      host: { bim, ...(got ? { onExportWarnings: (warnings: readonly string[]) => { got.push(...warnings); } } : {}) },
      laneKey: null, log: (level, message) => { log.push(`${level}: ${message}`); },
    };
    const code = `bim.export.ifc(undefined, { filename: ${JSON.stringify(name)} }); ${after}`;
    return { log, done: scriptNode.run(ctx, {}, { code, timeoutMs: 10_000 }) };
  };
  return run;
}

describe('export warnings of Script nodes that share a sandbox (#14672)', () => {
  it('reach the host of each of two runs at the same time', async () => {
    const run = setup(), first: string[] = [], second: string[] = [];
    const runs = [run('first', first), run('second', second)];
    await Promise.all(runs.map(({ done }) => done));
    expect({ first, second }).toEqual({ first: ['lost in first'], second: ['lost in second'] });
    expect(runs.map(({ log }) => log)).toEqual([['warn: lost in first'], ['warn: lost in second']]);
  });

  it('are not lost, or given to the wrong host, beside a run whose host does not ask for them', async () => {
    for (const order of [['asks', 'silent'], ['silent', 'asks']]) {
      const run = setup(), got: string[] = [];
      await Promise.all(order.map((name) => run(name, name === 'asks' ? got : undefined).done));
      expect(got, order.join(', ')).toEqual(['lost in asks']);
    }
  });

  it('do not go to the host of a script that threw before', async () => {
    const run = setup(), first: string[] = [], third: string[] = [];
    const results = await Promise.allSettled([
      run('first', first, 'throw new Error("boom")').done, run('second').done, run('third', third).done,
    ]);
    expect(results.map(({ status }) => status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect({ first, third }).toEqual({ first: ['lost in first'], third: ['lost in third'] });
  });
});
