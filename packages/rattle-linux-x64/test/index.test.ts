/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  getRattleBinDir, hasInstalledRattleBinaries, PLATFORM_PACKAGE_NAME, RATTLE_ARCH, RATTLE_PLATFORM,
  RATTLE_RELEASE_BINARIES, RATTLE_RELEASE_BUNDLES,
} from '../src/index.js';

const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));

describe('@ifc-lite/rattle-linux-x64', () => {
  it('declares Linux x64 target metadata and all 31 release binaries + 6 bundles', () => {
    expect(PLATFORM_PACKAGE_NAME).toBe('@ifc-lite/rattle-linux-x64');
    expect(RATTLE_PLATFORM).toBe('linux');
    expect(RATTLE_ARCH).toBe('x64');
    expect(RATTLE_RELEASE_BINARIES).toHaveLength(31);
    expect(new Set(RATTLE_RELEASE_BINARIES).size).toBe(31);
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-schema-check');
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-mvd');
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-where');
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-type');
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-exptype');
    expect(RATTLE_RELEASE_BINARIES).toContain('ifc-expwhere');
    expect(RATTLE_RELEASE_BUNDLES).toHaveLength(6);
    expect(basename(getRattleBinDir())).toBe('bin');
  });

  it('ships in the container image exactly what the package declares', () => {
    const dockerfile = readFileSync(new URL('../../../docker/rattle/Dockerfile', import.meta.url), 'utf8');
    const copied = [...dockerfile.matchAll(/^COPY \\\n((?:.*\\\n)+?)\s+\/stage\/$/gm)].flatMap(match => match[1].split(/[\s\\]+/).filter(Boolean));
    expect(copied.sort()).toEqual([...RATTLE_RELEASE_BINARIES, ...RATTLE_RELEASE_BUNDLES, 'SHA256SUMS'].sort());
  });

  it.each(['ifc-schema-check', 'ifc-certify'])('detects whether core binaries are executable (%s)', unified => {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-pkg-'));
    temporary.push(dir);
    expect(hasInstalledRattleBinaries(dir)).toBe(false);
    for (const name of ['ifc-parse', 'ifc-check']) {
      const file = join(dir, name);
      writeFileSync(file, '#!/bin/sh\nexit 0\n');
      chmodSync(file, 0o755);
    }
    // Missing unified binary must return false.
    expect(hasInstalledRattleBinaries(dir)).toBe(false);
    // Non-executable unified binary must also return false.
    const unifiedPath = join(dir, unified);
    writeFileSync(unifiedPath, '#!/bin/sh\nexit 0\n');
    chmodSync(unifiedPath, 0o644);
    expect(hasInstalledRattleBinaries(dir)).toBe(false);
    // Executable unified binary completes the core set.
    chmodSync(unifiedPath, 0o755);
    expect(hasInstalledRattleBinaries(dir)).toBe(true);
  });
});
