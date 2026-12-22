/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `analyzeCommand` accepted `--out` in its positional-argument exclusion
 * list (so the path wasn't mistaken for the input file) but never actually
 * wrote to it — results only ever went to stdout (`--json`) or a stderr
 * summary. A user running `ifc-lite analyze model.ifc --viewer 3456
 * --type IfcWall --out results.json` got no error and no file: a silent
 * no-op. These tests pin the fix (write match results as JSON to --out)
 * and the pre-existing stdout/`--json` behaviour it must not disturb.
 */

import { mkdtemp, readFile, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { analyzeCommand } from './analyze.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_IFC = join(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');

describe('analyzeCommand --out', () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let fetchSpy: MockInstance<typeof fetch>;

  afterEach(() => {
    stdoutSpy?.mockRestore();
    stderrSpy?.mockRestore();
    fetchSpy?.mockRestore();
  });

  it('writes match results as JSON to --out instead of stdout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-analyze-'));
    const out = join(dir, 'results.json');
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    await analyzeCommand([SAMPLE_IFC, '--viewer', '3456', '--type', 'IfcWall', '--color', 'red', '--out', out]);

    // Regression guard for the original bug: the file must actually exist.
    await expect(access(out)).resolves.toBeUndefined();
    const written = JSON.parse(await readFile(out, 'utf-8'));
    expect(Array.isArray(written)).toBe(true);
    expect(written[0]).toMatchObject({ rule: 'IfcWall' });
    expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:3456/api/command', expect.objectContaining({ method: 'POST' }));

    // --out must suppress the stdout JSON payload — it goes to the file, not both places.
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.join('')).not.toContain('"rule"');
  });

  it('still prints JSON to stdout when --out is absent (baseline, unchanged by the fix)', async () => {
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    await analyzeCommand([SAMPLE_IFC, '--viewer', '3456', '--type', 'IfcWall', '--color', 'red', '--json']);

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stdoutCalls).toContain('"rule"');
    expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:3456/api/command', expect.objectContaining({ method: 'POST' }));
  });
});

/**
 * `--isolate` only sent the `isolateEntities` viewer command when the rule
 * matched at least one entity (`rule.isolate && matchedIds.length > 0`).
 * `viewer-html.ts`'s `isolateEntities` handler fades every entity NOT named
 * in `ids`, so an empty `ids` array is how "isolate to nothing" is spelled
 * -- exactly what a zero-match rule should show. Gating on `matchedIds.length
 * > 0` skipped the command entirely instead, silently leaving whatever the
 * viewer had on screen before the rule ran. These tests pin: the command is
 * sent (with an empty `ids`) when the rule matches nothing, and is NOT sent
 * at all when `--isolate` is absent.
 */
describe('analyzeCommand --isolate on a zero-match rule', () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let fetchSpy: MockInstance<typeof fetch>;

  afterEach(() => {
    stderrSpy?.mockRestore();
    fetchSpy?.mockRestore();
  });

  it('still sends isolateEntities with an empty ids array when the rule matches nothing', async () => {
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    // IfcFurnishingElement does not occur in the sample model: the rule
    // matches zero entities, but --isolate is still requested.
    await analyzeCommand([SAMPLE_IFC, '--viewer', '3456', '--type', 'IfcFurnishingElement', '--isolate', '--json']);

    const isolateCalls = fetchSpy.mock.calls.filter(([, init]) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      return body.includes('"isolateEntities"');
    });
    expect(isolateCalls).toHaveLength(1);
    const body = JSON.parse(String(isolateCalls[0][1]?.body));
    expect(body).toEqual({ action: 'isolateEntities', ids: [] });
  });

  it('does not send isolateEntities at all when --isolate is absent', async () => {
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    await analyzeCommand([SAMPLE_IFC, '--viewer', '3456', '--type', 'IfcFurnishingElement', '--json']);

    const isolateCalls = fetchSpy.mock.calls.filter(([, init]) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      return body.includes('"isolateEntities"');
    });
    expect(isolateCalls).toHaveLength(0);
  });
});

/**
 * Positional detection skipped the value after nine value flags but not
 * after `--name`, so `ifc-lite analyze --name Walls model.ifc ...` loaded a
 * file called `Walls`. These tests pin the input file and the rule name for
 * each flag order, including value flags and a boolean flag written before
 * the file (a boolean flag must not swallow the path either).
 */
describe('analyzeCommand flag order', () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let fetchSpy: MockInstance<typeof fetch>;

  afterEach(() => {
    stdoutSpy?.mockRestore();
    stderrSpy?.mockRestore();
    fetchSpy?.mockRestore();
  });

  async function runAnalyze(args: string[]): Promise<{ results: Array<{ rule: string }>; stderr: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'ifc-analyze-order-'));
    const out = join(dir, 'results.json');
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    await analyzeCommand([...args, '--out', out]);
    const stderr = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    return { results: JSON.parse(await readFile(out, 'utf-8')), stderr };
  }

  it('reads the file when --name <value> comes before it', async () => {
    const { results, stderr } = await runAnalyze(['--name', 'Walls', SAMPLE_IFC, '--viewer', '3456', '--type', 'IfcWall']);
    expect(stderr).toContain(`Loading ${SAMPLE_IFC}...`);
    expect(results[0].rule).toBe('Walls');
  });

  it('reads the file when --name <value> comes after it', async () => {
    const { results, stderr } = await runAnalyze([SAMPLE_IFC, '--name', 'Walls', '--viewer', '3456', '--type', 'IfcWall']);
    expect(stderr).toContain(`Loading ${SAMPLE_IFC}...`);
    expect(results[0].rule).toBe('Walls');
  });

  it('reads the file when value flags and a boolean flag come before it', async () => {
    const { results, stderr } = await runAnalyze([
      '--viewer', '3456', '--type', 'IfcWall', '--name', 'Walls', '--color', 'red',
      '--palette', 'blue-red', '--isolate', SAMPLE_IFC,
    ]);
    expect(stderr).toContain(`Loading ${SAMPLE_IFC}...`);
    expect(results[0].rule).toBe('Walls');
  });
});

/**
 * #13382: every viewer request ended in `.catch(() => {})` and its HTTP status
 * was never read, so a stopped viewer or a refused command looked like a
 * successful run.
 */
describe('analyzeCommand viewer failures (#13382)', () => {
  let previousExitCode: typeof process.exitCode;
  let stderr: string;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = 0;
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
  });

  /** A real HTTP server on a free port, answering every command with `status`. */
  async function startViewer(status: number): Promise<{ port: number; requests: () => number; close: () => Promise<void> }> {
    let requests = 0;
    const server = createServer((req, res) => {
      requests++;
      req.resume();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: status === 200 }));
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return {
      port: (server.address() as AddressInfo).port,
      requests: () => requests,
      close: () => new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections();
      }),
    };
  }

  /** `--isolate` and the colour make two commands for the one matching wall. */
  async function analyzeWalls(port: number): Promise<Array<{ matched: number }>> {
    const out = join(await mkdtemp(join(tmpdir(), 'ifc-analyze-viewer-')), 'results.json');
    await analyzeCommand([SAMPLE_IFC, '--viewer', String(port), '--type', 'IfcWall', '--isolate', '--out', out]);
    return JSON.parse(await readFile(out, 'utf-8'));
  }

  it('reports an unreachable viewer once, exits non-zero and still writes the matches', async () => {
    const viewer = await startViewer(200);
    await viewer.close();
    const results = await analyzeWalls(viewer.port);
    expect(stderr.match(/Could not connect to viewer/g)).toHaveLength(1);
    expect(stderr).toContain(`Error: Could not connect to viewer at port ${viewer.port}: `);
    expect(process.exitCode).toBe(1);
    expect(results[0].matched).toBeGreaterThan(0);
  });

  it('reports an HTTP error, exits non-zero and sends nothing more', async () => {
    const viewer = await startViewer(400);
    try {
      const results = await analyzeWalls(viewer.port);
      expect(stderr).toContain('Error: Viewer HTTP 400: Bad Request');
      expect(process.exitCode).toBe(1);
      expect(viewer.requests()).toBe(1);
      expect(results[0].matched).toBeGreaterThan(0);
    } finally {
      await viewer.close();
    }
  });

  it('stays quiet and exits zero when the viewer accepts every command', async () => {
    const viewer = await startViewer(200);
    try {
      await analyzeWalls(viewer.port);
      expect(stderr).not.toContain('Error:');
      expect(process.exitCode).toBe(0);
      expect(viewer.requests()).toBe(2);
    } finally {
      await viewer.close();
    }
  });
});
