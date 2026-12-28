/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { renameSync, symlinkSync } from 'node:fs';
import { chmod, unlink, lstat, mkdir, mkdtemp, link, readFile, realpath, stat, symlink, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import type { FlowCheckpoint } from '@ifc-lite/flow/checkpoint';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSafePath } from './safe-path.js';
import { DEFAULT_CONFIG, InMemoryModelRegistry, NOOP_PROGRESS, SILENT_LOGGER, type ToolContext } from './context.js';
import { fullScope } from './auth/scope.js';
import { writeTransformOutput } from './tools/transform-schema.js';
import { SafeCheckpointStore, writeOutputFile } from './safe-write.js';
import { ToolExecutionError } from './errors.js';

interface Stub {
  config: { allowedPaths?: string[] };
  registry: { list(): Array<{ filePath?: string }> };
}

function makeCtx(allowedPaths?: string[], modelFiles: string[] = []): Stub {
  return {
    config: { allowedPaths },
    registry: { list: () => modelFiles.map((f) => ({ filePath: f })) },
  };
}

/** A real tool context for the shared output writer, rooted at `root`. */
function toolCtx(root: string): ToolContext {
  return {
    registry: new InMemoryModelRegistry(),
    scope: fullScope(),
    progress: NOOP_PROGRESS,
    log: SILENT_LOGGER,
    signal: new AbortController().signal,
    config: { ...DEFAULT_CONFIG, allowedPaths: [root] },
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe('resolveSafePath', () => {
  let scratch: string;

  beforeEach(async () => {
    // realpath() so the root is canonical: on macOS tmpdir() lives under
    // /var, a symlink to /private/var. resolveSafePath always returns
    // realpath-canonicalized paths, so the test's expected values must be
    // canonical too — otherwise every `toBe(resolve(...))` assertion fails.
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'mcp-safe-path-')));
  });

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  describe('with explicit --allow roots', () => {
    it('accepts a path inside an allowed root for read', async () => {
      const file = join(scratch, 'model.ifc');
      await writeFile(file, 'ISO-10303-21;');
      const out = await resolveSafePath(file, makeCtx([scratch]), 'read');
      expect(out).toBe(resolve(file));
    });

    it('accepts a write path inside an allowed root even if the file does not exist', async () => {
      const file = join(scratch, 'new-file.ifc');
      const out = await resolveSafePath(file, makeCtx([scratch]), 'write');
      expect(out).toBe(resolve(file));
    });

    it('rejects a path outside every allowed root', async () => {
      const other = await mkdtemp(join(tmpdir(), 'mcp-other-'));
      try {
        await expect(
          resolveSafePath(join(other, 'evil.ifc'), makeCtx([scratch]), 'write'),
        ).rejects.toBeInstanceOf(ToolExecutionError);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    it('accepts the allowed root itself, not just paths beneath it', async () => {
      // `ensureWithinRoots` is `absolute === root || absolute.startsWith(root + sep)`.
      // Every other test in this file passes a path strictly *inside* a root, so
      // the equality arm was never exercised and could be deleted: an operator
      // who passed `--allow <dir>` and then named that same directory as a tool
      // argument would be told their own allowed root is outside allowed roots.
      await expect(resolveSafePath(scratch, makeCtx([scratch]), 'read')).resolves.toBe(scratch);

      // Counter-example, so the assertion above is about the boundary rule and
      // not about the guard being off: the root's *parent* is still refused.
      await expect(
        resolveSafePath(resolve(scratch, '..'), makeCtx([scratch]), 'read'),
      ).rejects.toThrow(/outside allowed roots/i);
    });

    it('accepts paths below a filesystem root passed as --allow / (#13674)', async () => {
      // A root that already ends in the separator must not get a second one,
      // or the check becomes startsWith('//') and nothing below it matches.
      const target = join(scratch, 'out.ifc');
      await expect(resolveSafePath(target, makeCtx(['/']), 'write')).resolves.toBe(resolve(target));
    });

    it('rejects a sibling whose prefix matches by string but not by path boundary', async () => {
      // /tmp/scratchAB vs allowed=/tmp/scratch
      const sibling = `${scratch}-sibling`;
      await mkdir(sibling, { recursive: true });
      try {
        await writeFile(join(sibling, 'a.ifc'), '');
        await expect(
          resolveSafePath(join(sibling, 'a.ifc'), makeCtx([scratch]), 'read'),
        ).rejects.toBeInstanceOf(ToolExecutionError);
      } finally {
        await rm(sibling, { recursive: true, force: true });
      }
    });
  });

  describe('symlink handling', () => {
    it('refuses a symlink that points outside the allowed root', async () => {
      const target = await mkdtemp(join(tmpdir(), 'mcp-target-'));
      const targetFile = join(target, 'secret.ifc');
      await writeFile(targetFile, 'secret');
      const link = join(scratch, 'link.ifc');
      try {
        await symlink(targetFile, link);
        await expect(
          resolveSafePath(link, makeCtx([scratch]), 'read'),
        ).rejects.toBeInstanceOf(ToolExecutionError);
      } finally {
        await rm(target, { recursive: true, force: true });
      }
    });

    it('refuses a write whose parent symlinks out of the allowed root', async () => {
      const target = await mkdtemp(join(tmpdir(), 'mcp-target-'));
      const linkedDir = join(scratch, 'linked');
      try {
        await symlink(target, linkedDir);
        await expect(
          resolveSafePath(join(linkedDir, 'new.ifc'), makeCtx([scratch]), 'write'),
        ).rejects.toBeInstanceOf(ToolExecutionError);
      } finally {
        await rm(target, { recursive: true, force: true });
      }
    });

    it.each(['read', 'write'] as const)('names the path given, not the file its link leads to, on %s', async (mode) => {
      const [allowed, project] = [join(scratch, 'allowed'), join(scratch, 'tower-project')];
      for (const folder of [allowed, project]) await mkdir(folder);
      const source = join(project, 'tower.ifc');
      await writeFile(source, 'a model');
      const [file, folder] = [join(allowed, 'file.ifc'), join(allowed, 'folder')];
      await symlink(source, file);
      await symlink(project, folder);
      const ctx = {
        config: { allowedPaths: [allowed] }, scope: { ...fullScope(), modelIds: ['other'] },
        registry: { list: () => [{ id: 'tower', filePath: source }] },
      };
      for (const path of [file, join(folder, 'tower.ifc')]) {
        const error = await resolveSafePath(path, ctx, mode).then(() => null, (e: unknown) => e as ToolExecutionError);
        expect(error?.message).toBe(`Path '${path}' is outside allowed roots`);
        expect(JSON.stringify(error?.toToolResult())).not.toContain('tower-project');
      }
    });

    it('accepts a file inside an allowed root that is itself a symlink', async () => {
      // Operator passes --allow <link>; the link points at the real workspace
      // dir. Files inside should be accepted even though their realpath lives
      // under the link's target rather than the configured root.
      const realWorkspace = await realpath(await mkdtemp(join(tmpdir(), 'mcp-realws-')));
      const linkedRoot = join(scratch, 'linked-root');
      try {
        await symlink(realWorkspace, linkedRoot);
        const file = join(realWorkspace, 'model.ifc');
        await writeFile(file, 'x');
        const out = await resolveSafePath(
          join(linkedRoot, 'model.ifc'),
          makeCtx([linkedRoot]),
          'read',
        );
        expect(out).toBe(resolve(file));
      } finally {
        await rm(realWorkspace, { recursive: true, force: true });
      }
    });

    it('accepts a symlink whose target stays inside the allowed root', async () => {
      const real = join(scratch, 'real.ifc');
      await writeFile(real, 'x');
      const link = join(scratch, 'link.ifc');
      await symlink(real, link);
      const out = await resolveSafePath(link, makeCtx([scratch]), 'read');
      expect(out).toBe(resolve(real));
    });

    it('refuses a parent swapped outside the root before the write plan is built (#13605 filesystem-authorization.safe-path-toctou)', async () => {
      const approved = join(scratch, 'approved');
      const retained = join(scratch, 'retained');
      const outside = await realpath(await mkdtemp(join(tmpdir(), 'mcp-race-outside-')));
      await mkdir(approved);
      const ctx = toolCtx(scratch);
      const output = await resolveSafePath(join(approved, 'out.ifc'), ctx, 'write');
      let swapped = false;
      // Runs after the writer validated the destination: swap its parent for a link out of the root.
      const swapParent = () => {
        if (swapped) return;
        swapped = true;
        renameSync(approved, retained);
        symlinkSync(outside, approved);
      };
      try {
        await expect(writeTransformOutput(ctx, [], output, bytes('blocked'), undefined, swapParent))
          .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
        expect(swapped).toBe(true);
        await expect(readFile(join(outside, 'out.ifc'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(join(retained, 'out.ifc'))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it('replaces an in-root hard link without changing its outside alias (#13605 filesystem-authorization.safe-path-toctou)', async () => {
      const outside = await realpath(await mkdtemp(join(tmpdir(), 'mcp-hardlink-outside-')));
      const victim = join(outside, 'victim.ifc');
      const alias = join(scratch, 'output.ifc');
      await writeFile(victim, 'outside content');
      await link(victim, alias);
      const ctx = toolCtx(scratch);
      const output = await resolveSafePath(alias, ctx, 'write');
      try {
        await writeTransformOutput(ctx, [], output, bytes('new export'));
        expect(await readFile(alias, 'utf-8')).toBe('new export');
        expect(await readFile(victim, 'utf-8')).toBe('outside content');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it.skipIf(process.platform === 'win32')('keeps a replaced file\'s exact mode and creates parents with the default mode (#13605)', async () => {
      const existing = join(scratch, 'shared.ifc');
      await writeFile(existing, 'old');
      await chmod(existing, 0o666);
      const ctx = toolCtx(scratch);
      await writeTransformOutput(ctx, [], await resolveSafePath(existing, ctx, 'write'), bytes('new'));
      expect((await stat(existing)).mode & 0o777).toBe(0o666);
      const nested = join(scratch, 'made', 'out.ifc');
      await writeTransformOutput(ctx, [], await resolveSafePath(nested, ctx, 'write'), bytes('new'));
      expect((await stat(join(scratch, 'made'))).mode & 0o777).toBe(0o777 & ~process.umask());
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps refusing a read-only destination (#13605)', async () => {
      const locked = join(scratch, 'locked.ifc');
      await writeFile(locked, 'protected');
      await chmod(locked, 0o444);
      const ctx = toolCtx(scratch);
      await expect(writeTransformOutput(ctx, [], await resolveSafePath(locked, ctx, 'write'), bytes('new')))
        .rejects.toThrow();
      expect(await readFile(locked, 'utf-8')).toBe('protected');
    });

    it('writes a long but legal filename (#13605)', async () => {
      const long = join(scratch, `${'m'.repeat(240)}.ifc`);
      const ctx = toolCtx(scratch);
      await writeTransformOutput(ctx, [], await resolveSafePath(long, ctx, 'write'), bytes('long'));
      expect(await readFile(long, 'utf-8')).toBe('long');
    });

    it.skipIf(process.platform === 'win32')('writes a POSIX filename that contains a backslash (#13605)', async () => {
      const named = join(scratch, 'phase\\2.ifc');
      const ctx = toolCtx(scratch);
      await writeTransformOutput(ctx, [], await resolveSafePath(named, ctx, 'write'), bytes('ok'));
      expect(await readFile(named, 'utf-8')).toBe('ok');
    });

    it.skipIf(process.platform === 'win32')('refuses a FIFO checkpoint without blocking (#13605)', async () => {
      const fifo = join(scratch, 'review.json');
      execFileSync('mkfifo', [fifo]);
      const store = new SafeCheckpointStore(await resolveSafePath(fifo, toolCtx(scratch), 'read'), toolCtx(scratch));
      await expect(store.load()).rejects.toThrow(/not a regular file/);
    }, 10_000);

    it.skipIf(process.platform === 'win32')('refuses to replace a FIFO with a regular file (#13605)', async () => {
      const fifo = join(scratch, 'pipe.ifc');
      execFileSync('mkfifo', [fifo]);
      const ctx = toolCtx(scratch);
      await expect(writeTransformOutput(ctx, [], await resolveSafePath(fifo, ctx, 'write'), bytes('x')))
        .rejects.toThrow(/not a regular file/);
      expect((await lstat(fifo)).isFIFO()).toBe(true);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps the GUID map when the output folder is not writable (#13605)', async () => {
      const folder = join(scratch, 'locked-dir');
      await mkdir(folder);
      const ifc = join(folder, 'out.ifc');
      const map = join(scratch, 'map.json'); // writable folder; only the IFC's folder is locked
      await writeFile(ifc, 'old ifc');
      await writeFile(map, 'old map');
      await chmod(folder, 0o555);
      const ctx = toolCtx(scratch);
      try {
        const output = await resolveSafePath(ifc, ctx, 'write');
        const sidecar = { path: await resolveSafePath(map, ctx, 'write'), argument: 'guid_map_path', data: 'new map' };
        await expect(writeTransformOutput(ctx, [], output, bytes('new ifc'), sidecar)).rejects.toThrow();
        expect(await readFile(map, 'utf-8')).toBe('old map');
        expect(await readFile(ifc, 'utf-8')).toBe('old ifc');
      } finally {
        await chmod(folder, 0o755);
      }
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps the GUID map when the primary cannot be replaced (#13605)', async () => {
      const ctx = toolCtx(scratch);
      const map = join(scratch, 'map.json');
      const fifo = join(scratch, 'fifo.ifc');
      const locked = join(scratch, 'readonly.ifc');
      execFileSync('mkfifo', [fifo]);
      await writeFile(locked, 'old ifc');
      await chmod(locked, 0o444);
      for (const primary of [fifo, locked]) {
        await writeFile(map, 'old map');
        const sidecar = { path: await resolveSafePath(map, ctx, 'write'), argument: 'guid_map_path', data: 'new map' };
        await expect(writeTransformOutput(ctx, [], await resolveSafePath(primary, ctx, 'write'), bytes('new'), sidecar))
          .rejects.toThrow();
        expect(await readFile(map, 'utf-8')).toBe('old map');
      }
    });

    it.skipIf(process.platform === 'win32')('refuses a FIFO as the GUID map destination (#13605)', async () => {
      const ctx = toolCtx(scratch);
      const fifo = join(scratch, 'map.fifo');
      execFileSync('mkfifo', [fifo]);
      const sidecar = { path: await resolveSafePath(fifo, ctx, 'write'), argument: 'guid_map_path', data: 'new map' };
      await expect(writeTransformOutput(ctx, [], await resolveSafePath(join(scratch, 'o.ifc'), ctx, 'write'), bytes('new'), sidecar))
        .rejects.toThrow(/not a regular file/);
      expect((await lstat(fifo)).isFIFO()).toBe(true);
    });

    it('refuses a dangling leaf link that points outside the root (#13605 filesystem-authorization.safe-path-toctou)', async () => {
      const outside = await realpath(await mkdtemp(join(tmpdir(), 'mcp-dangling-outside-')));
      const escaped = join(outside, 'escaped.ifc');
      const dangling = join(scratch, 'dangling.ifc');
      await symlink(escaped, dangling);
      const ctx = toolCtx(scratch);
      try {
        // Validation canonicalises a dangling link to its in-root name, so only the write can refuse it.
        const output = await resolveSafePath(dangling, ctx, 'write');
        await expect(writeTransformOutput(ctx, [], output, bytes('escaped')))
          .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
        await expect(readFile(escaped)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });
  });

  describe('sensitive home directories', () => {
    it('refuses paths under $HOME/.ssh even with the parent in --allow', async () => {
      const home = homedir();
      await expect(
        resolveSafePath(join(home, '.ssh', 'authorized_keys'), makeCtx([home]), 'write'),
      ).rejects.toThrow(/sensitive home entry/i);
    });

    it('refuses ~/.aws/credentials specifically', async () => {
      const home = homedir();
      await expect(
        resolveSafePath(join(home, '.aws', 'credentials'), makeCtx([home]), 'write'),
      ).rejects.toThrow(/sensitive home entry/i);
    });

    it('refuses ~/.zshrc (shell startup / write-to-execute)', async () => {
      const home = homedir();
      await expect(
        resolveSafePath(join(home, '.zshrc'), makeCtx([home]), 'write'),
      ).rejects.toThrow(/sensitive home entry/i);
    });

    it('refuses other shell startup files and ~/.config', async () => {
      const home = homedir();
      for (const entry of ['.bashrc', '.profile', '.bash_profile', '.zprofile', '.zshenv', '.gitconfig']) {
        await expect(
          resolveSafePath(join(home, entry), makeCtx([home]), 'write'),
        ).rejects.toThrow(/sensitive home entry/i);
      }
      // `.config` is a directory: entries beneath it are refused too.
      await expect(
        resolveSafePath(join(home, '.config', 'app', 'secrets.json'), makeCtx([home]), 'write'),
      ).rejects.toThrow(/sensitive home entry/i);
    });

    it('allows ordinary $HOME paths', async () => {
      const home = homedir();
      const file = join(home, 'a-non-sensitive-file.ifc');
      const out = await resolveSafePath(file, makeCtx([home]), 'write');
      expect(out).toBe(resolve(file));
    });
  });

  describe('without --allow (default workspace)', () => {
    it('falls back to cwd / tmpdir / model dirs', async () => {
      const file = join(scratch, 'unallowed-but-tmp.ifc');
      // scratch is inside tmpdir by construction, so the default should accept it.
      const out = await resolveSafePath(file, makeCtx(undefined), 'write');
      expect(out).toBe(resolve(file));
    });

    it('uses the loaded models directory as a default root', async () => {
      const modelDir = await realpath(await mkdtemp(join(tmpdir(), 'mcp-model-')));
      const sibling = join(modelDir, 'export.csv');
      try {
        const out = await resolveSafePath(
          sibling,
          makeCtx(undefined, [join(modelDir, 'model.ifc')]),
          'write',
        );
        expect(out).toBe(resolve(sibling));
      } finally {
        await rm(modelDir, { recursive: true, force: true });
      }
    });
  });

  describe('loaded source protection (GHSA-xf2f-wgcc-928h)', () => {
    it.each([undefined, 'explicit'])('rejects source aliases with %s roots', async (mode) => {
      const source = join(scratch, 'model.ifc');
      const symbolic = join(scratch, 'alias.csv');
      const hard = join(scratch, 'alias.json');
      await writeFile(source, 'original model bytes');
      await symlink(source, symbolic);
      await link(source, hard);
      await writeFile(join(scratch, 'other.ifc'), 'other model');
      const ctx = makeCtx(mode ? [scratch] : undefined, [join(scratch, 'other.ifc'), symbolic]);
      for (const target of [source, symbolic, hard]) {
        await expect(resolveSafePath(target, ctx, 'write')).rejects.toThrow(/overwrite loaded model/);
        expect(await readFile(source, 'utf8')).toBe('original model bytes');
      }
      await expect(resolveSafePath(source, ctx, 'read')).resolves.toBe(source);
      const output = join(scratch, 'output.ifc');
      await expect(resolveSafePath(output, ctx, 'write')).resolves.toBe(output);
      await writeFile(output, 'previous export');
      await expect(resolveSafePath(output, ctx, 'write')).resolves.toBe(output);
    });

    it('refuses surviving hard links when the loaded source path disappears (#8705)', async () => {
      const source = join(scratch, 'source.ifc');
      const alias = join(scratch, 'surviving.csv');
      await writeFile(source, 'original model');
      await link(source, alias);
      const ctx = makeCtx([scratch], [source]);
      await unlink(source);
      await expect(resolveSafePath(alias, ctx, 'write')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(await readFile(alias, 'utf8')).toBe('original model');
      const fresh = join(scratch, 'fresh.csv');
      await expect(resolveSafePath(fresh, ctx, 'write')).resolves.toBe(fresh);
      // An unavailable source identity also makes unrelated existing targets
      // unverifiable. Removing the model from the registry restores writes.
      const previous = join(scratch, 'previous.csv');
      await writeFile(previous, 'previous export');
      await expect(resolveSafePath(previous, ctx, 'write')).rejects.toThrow(/Cannot verify loaded model/);
      await expect(resolveSafePath(previous, makeCtx([scratch]), 'write')).resolves.toBe(previous);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'returns PERMISSION_DENIED for filesystem access errors (#8705)', async () => {
        const locked = join(scratch, 'locked');
        await mkdir(locked);
        const source = join(locked, 'source.ifc');
        await writeFile(source, 'original model');
        await chmod(locked, 0);
        try {
          await expect(resolveSafePath(source, makeCtx([scratch]), 'write'))
            .rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
        } finally {
          await chmod(locked, 0o700);
        }
        expect(await readFile(source, 'utf8')).toBe('original model');
      },
    );

    it('protects a loaded source path even if the source was removed', async () => {
      const source = join(scratch, 'removed.ifc');
      await expect(resolveSafePath(source, makeCtx([scratch], [source]), 'write'))
        .rejects.toThrow(/overwrite loaded model/);
    });
  });

  describe('what a refusal to overwrite a loaded model says', () => {
    const CODE = 'PERMISSION_DENIED';
    const HIDDEN = (output: string) => `Refusing to write to ${output}. Choose a different output file.`;
    let source: string;
    /** The three ways to name the model's file: its own path, a symbolic link and a hard link. */
    let targets: string[];

    beforeEach(async () => {
      await mkdir(join(scratch, 'tower-project'));
      source = join(scratch, 'tower-project', 'tower.ifc');
      targets = [source, join(scratch, 'symbolic.csv'), join(scratch, 'hard.csv')];
      await writeFile(source, 'original model');
      await symlink(source, targets[1]);
      await link(source, targets[2]);
    });

    /** A context whose token may read the models `modelIds`, with `files` loaded by id. */
    const scoped = (modelIds: string[], files: Record<string, string>) => ({
      config: { allowedPaths: [scratch] },
      registry: { list: () => Object.entries(files).map(([id, filePath]) => ({ id, filePath })) },
      scope: { ...fullScope(), modelIds },
    });
    async function refusal(work: Promise<unknown>) {
      const error = await work.then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ToolExecutionError);
      const { code, message, details, hint } = error as ToolExecutionError;
      return { code, message, details, hint };
    }

    it('names the path as the caller gave it when the token may read the model', async () => {
      for (const target of targets) {
        expect(await refusal(resolveSafePath(target, scoped(['tower'], { tower: source }), 'write'))).toEqual({
          code: CODE, details: undefined, hint: undefined,
          message: `Refusing to overwrite loaded model: '${target}' is its source file. Choose a different output file.`,
        });
      }
    });

    it('mentions no model the token may not read', async () => {
      for (const target of targets) {
        expect(await refusal(resolveSafePath(target, scoped(['other'], { tower: source }), 'write')))
          .toEqual({ code: CODE, message: HIDDEN(`'${target}'`), details: undefined, hint: undefined });
      }
    });

    it('gives the reason when one of two models with the file may be read', async () => {
      const { message } = await refusal(resolveSafePath(source, scoped(['copy'], { tower: source, copy: source }), 'write'));
      expect(message).toContain('loaded model');
    });

    it.each(['missing', 'no longer in a directory'])('says the same when the file of the model is %s', async (state) => {
      const previous = join(scratch, 'previous.csv');
      await writeFile(previous, 'previous export');
      await rm(join(scratch, 'tower-project'), { recursive: true });
      if (state !== 'missing') await writeFile(join(scratch, 'tower-project'), 'a file now');
      expect(await refusal(resolveSafePath(previous, scoped(['other'], { tower: source }), 'write')))
        .toEqual({ code: CODE, message: HIDDEN(`'${previous}'`), details: undefined, hint: undefined });
      const { message } = await refusal(resolveSafePath(previous, scoped(['tower'], { tower: source }), 'write'));
      expect(message).toContain("Cannot verify loaded model 'tower'");
      expect(message).not.toContain('tower-project');
    });

    it('holds for a write to a path that is resolved already, and for a checkpoint store', async () => {
      const hidden = scoped(['other'], { tower: source });
      expect((await refusal(writeOutputFile(source, 'x', hidden))).message).toBe(HIDDEN('the output file'));
      const store = new SafeCheckpointStore(source, { ...toolCtx(scratch), ...hidden } as unknown as ToolContext);
      expect((await refusal(store.write({} as FlowCheckpoint, null))).message).toBe(HIDDEN('the output file'));
      expect(await readFile(source, 'utf8')).toBe('original model');
    });
  });

  describe('which allowed folders a refusal lists', () => {
    const outside = join(parse(process.cwd()).root, 'outside-every-root', 'x.csv');
    const model = (folder: string, name: string) => join(scratch, folder, name);
    const scoped = (modelIds: string[], files: Record<string, string>, allowedPaths?: string[]) => ({
      ...toolCtx(scratch),
      config: { ...DEFAULT_CONFIG, allowedPaths },
      registry: { list: () => Object.entries(files).map(([id, filePath]) => ({ id, filePath })) },
      scope: { ...fullScope(), modelIds },
    }) as unknown as ToolContext;
    /** The folders listed, after checking that the whole answer to the client spells no other model folder. */
    async function listed(work: Promise<unknown>, absent: string[]) {
      const error = await work.then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ToolExecutionError);
      const answer = (error as ToolExecutionError).toToolResult();
      for (const folder of absent) expect(JSON.stringify(answer)).not.toContain(folder);
      return (error as ToolExecutionError).details?.roots;
    }
    let defaults: string[];
    beforeEach(async () => {
      for (const folder of ['tower-project', 'bridge-project']) await mkdir(join(scratch, folder));
      defaults = [...new Set([resolve(process.cwd()), await realpath(process.cwd()), resolve(tmpdir()), await realpath(tmpdir())])];
    });

    it.each(['read', 'write'] as const)('leaves out the folder of a hidden model on %s', async (mode) => {
      const files = { tower: model('tower-project', 'tower.ifc'), bridge: model('bridge-project', 'bridge.ifc') };
      expect(await listed(resolveSafePath(outside, scoped(['bridge'], files), mode), ['tower-project']))
        .toEqual([join(scratch, 'bridge-project'), ...defaults]);
      expect(await listed(resolveSafePath(outside, scoped([], files), mode), []))
        .toEqual([join(scratch, 'tower-project'), join(scratch, 'bridge-project'), ...defaults]);
    });

    it('keeps a folder that a readable model shares with a hidden one, whichever was loaded first', async () => {
      const tower = model('tower-project', 'tower.ifc');
      const annex = model('tower-project', 'annex.ifc');
      for (const files of [{ tower, annex }, { annex, tower }]) {
        expect(await listed(resolveSafePath(outside, scoped(['annex'], files as Record<string, string>), 'write'), []))
          .toEqual([join(scratch, 'tower-project'), ...defaults]);
      }
    });

    it('lists only the default folders to a token that may read none of the models', async () => {
      const files = { tower: model('tower-project', 'tower.ifc'), bridge: model('bridge-project', 'bridge.ifc') };
      expect(await listed(resolveSafePath(outside, scoped(['none'], files), 'read'), ['tower-project', 'bridge-project'])).toEqual(defaults);
    });

    it('lists the folders of --allow to every token', async () => {
      const files = { tower: model('tower-project', 'tower.ifc') };
      const allow = [join(scratch, 'tower-project')];
      expect(await listed(resolveSafePath(outside, scoped(['none'], files, allow), 'read'), [])).toEqual(allow);
    });

    it('leaves it out for a checkpoint store too, whose folders are fixed', async () => {
      const files = { tower: model('tower-project', 'tower.ifc') };
      const store = new SafeCheckpointStore(outside, scoped(['none'], files));
      expect(await listed(store.write({} as FlowCheckpoint, null), ['tower-project'])).toEqual(defaults);
    });
  });

  describe('input validation', () => {
    it('rejects an empty string', async () => {
      await expect(
        resolveSafePath('', makeCtx([scratch]), 'read'),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    });

    it('rejects non-string input', async () => {
      await expect(
        resolveSafePath(undefined, makeCtx([scratch]), 'read'),
      ).rejects.toBeInstanceOf(ToolExecutionError);
    });

    it('rejects a read of a non-existent file', async () => {
      await expect(
        resolveSafePath(join(scratch, 'nope.ifc'), makeCtx([scratch]), 'read'),
      ).rejects.toThrow(/does not exist/i);
    });

    it('handles write paths whose immediate ancestor is the filesystem root', async () => {
      // Regression: segment slicing must use basename(), not length-based
      // arithmetic, so a parent of `/` does not silently drop a character.
      // We can't actually write to `/<random>` in tests, so check the
      // intermediate behaviour by asking for a path that resolves through
      // root-as-ancestor and confirming the rejection message names the
      // *complete* requested path rather than a chopped one.
      const requested = '/this-segment-must-stay-intact';
      await expect(
        resolveSafePath(requested, makeCtx([scratch]), 'write'),
      ).rejects.toThrow(/this-segment-must-stay-intact/);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'warns and ignores an inaccessible allowed root without denying another readable root',
      async () => {
        const readable = join(scratch, 'readable');
        const deniedParent = join(scratch, 'denied');
        const deniedRoot = join(deniedParent, 'private');
        await mkdir(readable);
        await mkdir(deniedRoot, { recursive: true });
        const file = join(readable, 'model.ifc');
        await writeFile(file, 'ISO-10303-21;');
        await chmod(deniedParent, 0o000);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
          const out = await resolveSafePath(file, makeCtx([readable, deniedRoot]), 'read');
          expect(out).toBe(resolve(file));
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(deniedRoot),
            expect.objectContaining({ code: 'EACCES' }),
          );
          await expect(
            resolveSafePath(join(deniedRoot, 'secret.ifc'), makeCtx([readable, deniedRoot]), 'read'),
          ).rejects.toBeInstanceOf(ToolExecutionError);
        } finally {
          warn.mockRestore();
          await chmod(deniedParent, 0o700);
        }
      },
    );
  });
});
