/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * In Node.js, library log lines under `IFC_DEBUG=true` must go to stderr so a
 * consuming program's stdout contains only its own output; in browsers,
 * `info` and `debug`/`caught` stay on `console.log` and `console.debug`.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from './logger.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logger stderr routing in Node', () => {
  it('keeps stdout strictly to the program output when IFC_DEBUG=true in a Node child process', async () => {
    const loggerEntry = fileURLToPath(new URL('./logger.ts', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'ifc-lite-logger-stderr-'));
    try {
      const bundledLogger = join(dir, 'logger.mjs');
      await build({
        entryPoints: [loggerEntry],
        bundle: true,
        outfile: bundledLogger,
        format: 'esm',
        platform: 'node',
        logLevel: 'silent',
      });
      const entryScript = join(dir, 'run.mjs');
      writeFileSync(
        entryScript,
        [
          `import { createLogger, logger } from ${JSON.stringify(pathToFileURL(bundledLogger).href)};`,
          `const log = createLogger('Parser');`,
          `log.info('phase started', { operation: 'scan', data: { count: 3 } });`,
          `log.debug('phase detail', { ms: 4 });`,
          `log.caught('recoverable issue', new Error('minor'));`,
          `log.warn('heads up');`,
          `log.error('boom', new Error('fail'));`,
          `logger.info('Global', 'global info');`,
          `logger.debug('Global', 'global debug');`,
          `process.stdout.write('PROGRAM_LINE_1\\n');`,
          `console.log('PROGRAM_LINE_2');`,
        ].join('\n'),
        'utf8',
      );

      const res = spawnSync(process.execPath, [entryScript], {
        env: { ...process.env, IFC_DEBUG: 'true' },
        encoding: 'utf8',
      });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toBe('PROGRAM_LINE_1\nPROGRAM_LINE_2\n');
      expect(res.stderr).toContain('[Parser] scan phase started');
      expect(res.stderr).toContain('[Parser] phase detail');
      expect(res.stderr).toContain('[Parser] recoverable issue (recovered):');
      expect(res.stderr).toContain('[Parser] heads up');
      expect(res.stderr).toContain('[Parser] boom:');
      expect(res.stderr).toContain('[Global] global info');
      expect(res.stderr).toContain('[Global] global debug');

      // Quiet by default without IFC_DEBUG: info/debug/caught stay silent, warn/error stay on stderr.
      const quietEnv = { ...process.env };
      delete quietEnv.IFC_DEBUG;
      const quiet = spawnSync(process.execPath, [entryScript], {
        env: quietEnv,
        encoding: 'utf8',
      });
      expect(quiet.status, quiet.stderr).toBe(0);
      expect(quiet.stdout).toBe('PROGRAM_LINE_1\nPROGRAM_LINE_2\n');
      expect(quiet.stderr).not.toContain('[Parser] scan phase started');
      expect(quiet.stderr).not.toContain('[Parser] phase detail');
      expect(quiet.stderr).not.toContain('[Parser] recoverable issue');
      expect(quiet.stderr).toContain('[Parser] heads up');
      expect(quiet.stderr).toContain('[Parser] boom:');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps console.log and console.debug in browser environments', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const hadStorage = 'localStorage' in globalThis;
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;

    try {
      (globalThis as Record<string, unknown>).window = {};
      (globalThis as Record<string, unknown>).localStorage = {
        getItem: (key: string) => (key === 'IFC_DEBUG' ? 'true' : null),
      };
      const log = createLogger('BrowserTest');
      log.info('browser info');
      log.debug('browser debug');
      log.caught('browser caught', new Error('soft'));

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(debugSpy).toHaveBeenCalledTimes(2);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      if (hadWindow) (globalThis as Record<string, unknown>).window = prevWindow;
      else delete (globalThis as Record<string, unknown>).window;
      if (hadStorage) (globalThis as Record<string, unknown>).localStorage = prevStorage;
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it('keeps original console methods in a windowless browser worker bundle with a process shim', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    const prevWindow = g.window;
    const prevProcess = g.process;
    const hadImportScripts = 'importScripts' in g;
    const prevImportScripts = g.importScripts;

    try {
      delete g.window;
      // Bundler process shim: exposes versions.node and env.IFC_DEBUG, but no real Node stdio streams.
      g.process = { versions: { node: '22.0.0' }, env: { IFC_DEBUG: 'true' } };
      const log = createLogger('WorkerShim');
      log.info('worker info');
      log.debug('worker debug');
      log.caught('worker caught', new Error('soft'));

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(debugSpy).toHaveBeenCalledTimes(2);
      expect(errorSpy).not.toHaveBeenCalled();

      // Web Worker global (importScripts present) stays on browser console even with a richer shim.
      logSpy.mockClear();
      debugSpy.mockClear();
      g.importScripts = () => undefined;
      g.process = {
        versions: { node: '22.0.0' },
        release: { name: 'node' },
        env: { IFC_DEBUG: 'true' },
        stderr: { write: () => true },
        stdout: { write: () => true },
      };
      log.info('web worker info');
      log.debug('web worker debug');

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(debugSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      g.process = prevProcess;
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
      if (hadImportScripts) g.importScripts = prevImportScripts;
      else delete g.importScripts;
    }
  });
});
