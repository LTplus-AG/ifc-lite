/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A sign error that the verified programs prove is an error for `ifc-lite validate --verified`: exit code 1. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { locateRattleBinaries } from '@ifc-lite/validate/rattle';
import { validateCommand } from './validate.js';

const BROKEN = fileURLToPath(new URL('../../../validate/parity/corpus/broken/wall-missing-globalid.ifc', import.meta.url));

afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

describe.skipIf(!locateRattleBinaries().available)('validate --verified on a sign error', () => {
  it('exits 1 for a negative colour, and names it beside the other errors', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'rattle-colour-'));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const file = join(directory, 'colour.ifc');
    writeFileSync(file, readFileSync(BROKEN, 'latin1').replace(/ENDSEC;\s*END-ISO/, '#900=IFCCOLOURRGB($,-1.,1.,1.);\n$&'), 'latin1');
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
    await validateCommand([file, '--verified', '--json']);
    expect(process.exitCode).toBe(1);
    const { verified } = JSON.parse(stdout) as { verified: { findings: Array<{ rule: string; instance: number }> } };
    expect(verified.findings.map(({ rule, instance }) => `${rule} #${instance}`).sort()).toEqual(['IfcNormalisedRatioMeasure.WR1 #900', 'not-optional #42']);
  }, 60_000);
});
