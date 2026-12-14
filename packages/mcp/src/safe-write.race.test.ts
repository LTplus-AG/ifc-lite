/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13605 filesystem-authorization.safe-path-toctou: a parent swapped after the
 * write plan was built must be refused by the helper's anchored walk, not
 * only by path re-validation.
 */
import { spawnSync } from 'node:child_process';
import { renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const afterPlan = vi.hoisted(() => ({ hook: undefined as (() => void) | undefined }));

vi.mock('./safe-path.js', async (original) => {
  const actual = await original<typeof import('./safe-path.js')>();
  return {
    ...actual,
    prepareSafeWritePath: async (...args: Parameters<typeof actual.prepareSafeWritePath>) => {
      const plan = await actual.prepareSafeWritePath(...args);
      afterPlan.hook?.();
      return plan;
    },
  };
});

const { removeOutputFile, writeOutputFile } = await import('./safe-write.js');
const { prepareSafeWritePath } = await import('./safe-path.js');
const { SAFE_WRITE_CHILD_SOURCE } = await import('./safe-write-child.js');
const { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } = await import('./context.js');
const { fullScope } = await import('./auth/scope.js');

describe.skipIf(process.platform === 'win32')('anchored write after a parent swap', () => {
  let scratch: string;
  let outside: string;
  beforeEach(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'mcp-race-root-')));
    outside = await realpath(await mkdtemp(join(tmpdir(), 'mcp-race-outside-')));
  });
  afterEach(async () => {
    afterPlan.hook = undefined;
    await rm(scratch, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  const toolCtx = () => ({
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [scratch] },
  });

  it('treats a destination deleted after planning as absent (#13605)', async () => {
    const target = join(scratch, 'map.json');
    let deleted = 0;
    afterPlan.hook = () => {
      unlinkSync(target);
      deleted += 1;
    };
    await writeFile(target, 'old');
    await removeOutputFile(target, toolCtx());
    expect(deleted).toBe(1);
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(target, 'old');
    await writeOutputFile(target, 'new', toolCtx());
    expect(deleted).toBe(2);
    expect(await readFile(target, 'utf-8')).toBe('new');
  });

  it('refuses a payload shorter than the header declares (#13605)', async () => {
    const target = join(scratch, 'out.ifc');
    await writeFile(target, 'good');
    const plan = await prepareSafeWritePath(target, toolCtx());
    const header = Buffer.from(JSON.stringify({ ...plan, operation: 'write', payloadLength: 10 }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    // What a host killed mid-export leaves on the helper's stdin.
    const run = spawnSync(process.execPath, ['--eval', SAFE_WRITE_CHILD_SOURCE], {
      cwd: plan.anchor,
      input: Buffer.concat([length, header, Buffer.from('abc')]),
    });
    expect(JSON.parse(run.stdout.toString('utf-8'))).toMatchObject({ ok: false, code: 'EINVAL' });
    expect(await readFile(target, 'utf-8')).toBe('good');
  });

  it('refuses when the parent becomes a link out of the root after planning', async () => {
    const approved = join(scratch, 'approved');
    await mkdir(approved);
    const ctx = toolCtx();
    let swapped = false;
    afterPlan.hook = () => {
      if (swapped) return;
      swapped = true;
      renameSync(approved, join(scratch, 'retained'));
      symlinkSync(outside, approved);
    };
    await expect(writeOutputFile(join(approved, 'out.ifc'), 'blocked', ctx))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED', details: { reason: 'path-changed' } });
    expect(swapped).toBe(true);
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(join(scratch, 'retained'))).toEqual([]);
  });
});
