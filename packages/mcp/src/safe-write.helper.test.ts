/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #13675: the write helper can be stopped, fails clearly, and keeps its roots. */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const child = vi.hoisted(() => ({ source: undefined as string | undefined }));
vi.mock('./safe-write-child.js', async (original) => {
  const actual = await original<typeof import('./safe-write-child.js')>();
  return { get SAFE_WRITE_CHILD_SOURCE() { return child.source ?? actual.SAFE_WRITE_CHILD_SOURCE; } };
});

const { removeOutputFile, writeOutputFile, SafeCheckpointStore, SHORT_OPERATION_TIMEOUT_MS } = await import('./safe-write.js');
const { prepareSafeWritePath } = await import('./safe-path.js');
const { SAFE_WRITE_CHILD_SOURCE } = await import('./safe-write-child.js');
const { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER } = await import('./context.js');
const { fullScope } = await import('./auth/scope.js');

/** A helper that never answers, like one blocked opening a FIFO. */
const HUNG = 'setInterval(() => {}, 1000);';

describe('safe write helper lifecycle (#13675)', () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'mcp-helper-')));
  });
  afterEach(async () => {
    child.source = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  const ctx = (signal = new AbortController().signal) => ({
    config: { allowedPaths: [scratch] },
    registry: { list: () => [] },
    signal,
  });

  it('stops a hung helper when the tool call is cancelled', async () => {
    child.source = HUNG;
    const abort = new AbortController();
    const write = writeOutputFile(join(scratch, 'out.ifc'), 'x', ctx(abort.signal));
    setTimeout(() => abort.abort(), 200);
    await expect(write).rejects.toMatchObject({ code: 'CANCELLED' });
  }, 10_000);

  it('stops a hung payload-free operation after its timeout', async () => {
    child.source = HUNG;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const remove = removeOutputFile(join(scratch, 'out.ifc'), ctx());
    const settled = expect(remove).rejects.toMatchObject({ code: 'TIMEOUT' });
    // Let planning finish and the timer get armed before advancing past it.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(SHORT_OPERATION_TIMEOUT_MS + 1);
    await settled;
  }, 10_000);

  it('explains a helper that cannot start because the Node binary is gone', async () => {
    const execPath = process.execPath;
    process.execPath = join(scratch, 'missing-node');
    try {
      await expect(writeOutputFile(join(scratch, 'out.ifc'), 'x', ctx())).rejects.toMatchObject({
        code: 'INTERNAL_ERROR',
        message: expect.stringContaining('could not start (ENOENT)'),
      });
    } finally {
      process.execPath = execPath;
    }
  });

  it('streams the payload to disk instead of buffering it whole', async () => {
    const target = join(scratch, 'big.ifc');
    const half = Buffer.alloc(4 * 1024 * 1024, 0x61);
    const plan = await prepareSafeWritePath(target, ctx());
    const header = Buffer.from(JSON.stringify({ ...plan, operation: 'write', payloadLength: half.length * 2 }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    const helper = spawn(process.execPath, ['--eval', SAFE_WRITE_CHILD_SOURCE], { cwd: plan.anchor });
    const output: Buffer[] = [];
    helper.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    const closed = new Promise((resolve) => helper.once('close', resolve));
    helper.stdin.write(Buffer.concat([length, header, half]));
    // With half the body sent and stdin still open, the temp file already holds it.
    await vi.waitFor(async () => {
      const temp = (await readdir(scratch)).find((name) => name.endsWith('.tmp'));
      expect(temp && (await stat(join(scratch, temp))).size).toBe(half.length);
    }, { timeout: 5000 });
    helper.stdin.end(half);
    await closed;
    expect(JSON.parse(Buffer.concat(output).toString('utf-8'))).toEqual({ ok: true, result: null });
    expect((await readFile(target)).length).toBe(half.length * 2);
    expect((await readdir(scratch)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  }, 10_000);

  it.skipIf(process.platform === 'win32')('removes temporary files a killed helper left, and only those', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const stale = ['.ifclite-0123456789abcdef01234567.tmp', 'out.ifc.4242.01234567-89ab-cdef-0123-456789abcdef.tmp'];
    const kept = [
      '.ifclite-fedcba9876543210fedcba98.tmp', // fresh: a write may still be streaming into it
      '.ifclite-0123456789abcdef01234567.old', // may hold the only copy of an output
      'other.ifc.4242.01234567-89ab-cdef-0123-456789abcdef.tmp', // another file's store temp
      'notes.tmp',
    ];
    for (const name of [...stale, ...kept]) {
      await writeFile(join(scratch, name), 'x');
      if (name !== kept[0]) await utimes(join(scratch, name), twoHoursAgo, twoHoursAgo);
    }
    await symlink(join(scratch, 'notes.tmp'), join(scratch, '.ifclite-aaaaaaaaaaaaaaaaaaaaaaaa.tmp'));
    await writeOutputFile(join(scratch, 'out.ifc'), 'new', ctx());
    expect((await readdir(scratch)).sort()).toEqual(
      [...kept, '.ifclite-aaaaaaaaaaaaaaaaaaaaaaaa.tmp', 'out.ifc'].sort());
  });

  it('keeps a checkpoint store working after the model that granted its root unloads', async () => {
    // No --allow: roots are cwd, the temp dir, and loaded models' folders.
    // Move the temp dir elsewhere so only the model folder covers `scratch`.
    vi.stubEnv('TMPDIR', await realpath(await mkdtemp(join(tmpdir(), 'mcp-helper-other-'))));
    vi.stubEnv('TMP', process.env.TMPDIR);
    vi.stubEnv('TEMP', process.env.TMPDIR);
    let models = [{ filePath: join(scratch, 'model.ifc') }];
    const toolCtx = {
      registry: Object.assign(new InMemoryModelRegistry(), { list: () => models }),
      scope: fullScope(), progress: NOOP_PROGRESS, log: SILENT_LOGGER,
      signal: new AbortController().signal,
      config: { ...DEFAULT_CONFIG, allowedPaths: undefined },
    };
    const store = new SafeCheckpointStore(join(scratch, 'review.json'), toolCtx as never);
    await expect(store.read('missing')).resolves.toBeNull();
    models = [];
    await expect(store.read('missing')).resolves.toBeNull();
    await rm(process.env.TMPDIR as string, { recursive: true, force: true });
  });
});
