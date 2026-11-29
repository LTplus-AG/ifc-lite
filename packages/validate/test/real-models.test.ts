/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Third-party models through @ifc-lite/parser's data store: agreement with the
 * cached ifcopenshell.validate findings, and a relative validation budget for a 2.5 MB model.
 * Skips when the fixture is absent: run `pnpm fixtures`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IfcParser } from '@ifc-lite/parser';
import { describe, expect, it } from 'vitest';
import { validateDataStore } from '../src/index.js';
import { compareFile } from '../parity/compare.js';
import type { OracleFinding } from '../parity/normalize.js';

const repoRoot = join(__dirname, '..', '..', '..');
const FZK = 'tests/models/ara3d/AC20-FZK-Haus.ifc';
const oracle: { files: Record<string, { findings: OracleFinding[] }> } = JSON.parse(
  readFileSync(join(__dirname, '..', 'parity', 'oracle-cache.json'), 'utf8'),
);

function readFzk(): ArrayBuffer {
  const bytes = readFileSync(join(repoRoot, FZK));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function cpuMicrosSince(start: NodeJS.CpuUsage): number {
  const { user, system } = process.cpuUsage(start);
  return user + system;
}

describe.skipIf(!existsSync(join(repoRoot, FZK)))(`${FZK} (pnpm fixtures)`, () => {
  it('agrees with ifcopenshell.validate finding for finding', async () => {
    const report = await validateDataStore(await new IfcParser().parseColumnar(readFzk()));
    const cmp = compareFile(FZK, 'real', report.schema, report.findings, oracle.files[FZK].findings, 0);
    expect({ fn: cmp.fn, fp: cmp.fp }).toEqual({ fn: [], fp: [] });
    expect(cmp.tp.length).toBeGreaterThan(100);
  }, 60_000);

  it('bounds validation work relative to parsing the same model (#11648)', async () => {
    const source = readFzk();
    const ratios: number[] = [];
    // CPU time excludes runner descheduling. Pair each validation with a fresh
    // in-process parse, and use the median to limit the effect of JIT and GC.
    for (let run = 0; run < 3; run++) {
      const parseStart = process.cpuUsage();
      const store = await new IfcParser().parseColumnar(source, { disableWorkerScan: true });
      const parseCpu = cpuMicrosSince(parseStart);
      const validateStart = process.cpuUsage();
      await validateDataStore(store);
      ratios.push(cpuMicrosSince(validateStart) / parseCpu);
    }
    ratios.sort((a, b) => a - b);
    // Healthy medians were 6–10x on Node 22 and 24. Leave room for differences in GC and JIT.
    expect(ratios[1], `validation / parse CPU ratios: ${ratios.map(ratio => ratio.toFixed(2)).join(', ')}`).toBeLessThan(20);
  }, 60_000);
});
