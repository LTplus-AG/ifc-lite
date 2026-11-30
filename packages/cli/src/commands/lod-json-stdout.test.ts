/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12144: `lod --level 0 --json` with no `--out` wrote the LOD0 document to stdout and
 * then a second `{level, file, output, elementCount}` summary after it: two
 * JSON documents back to back, which no JSON parser accepts, exit 0. With
 * `--out` the document goes to the file and the summary is the only stdout.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Committed viewer demo sample, so this never needs `pnpm fixtures`.
const SAMPLE_IFC = resolve(__dirname, '../../../../apps/viewer/public/samples/hello-wall.ifc');
const CASE_TIMEOUT_MS = 300_000;

let outDir: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
  outDir = undefined;
});

async function stdoutOf(args: string[]): Promise<string> {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const { lodCommand } = await import('./lod.js');
  await lodCommand(args);
  return chunks.join('');
}

/** One JSON document, or `undefined` when the text is not exactly one. */
function parseSingle<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

describe('lod --level 0 --json keeps stdout to one JSON document', () => {
  it('without --out, stdout parses and is the LOD0 document', async () => {
    const text = await stdoutOf([SAMPLE_IFC, '--level', '0', '--json']);
    const parsed = parseSingle<{ schema?: string; lod?: number }>(text);
    expect(parsed, 'stdout is exactly one JSON document').toBeDefined();
    expect(parsed?.schema).toBe('ifc-lite-geometry');
    expect(parsed?.lod).toBe(0);
  }, CASE_TIMEOUT_MS);

  it('with --out, stdout is the summary and the document went to the file', async () => {
    outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-lod-'));
    const out = join(outDir, 'l0.json');
    const text = await stdoutOf([SAMPLE_IFC, '--level', '0', '--out', out, '--json']);
    const parsed = parseSingle<{ level?: number; output?: string; elementCount?: number }>(text);
    expect(parsed?.level).toBe(0);
    expect(parsed?.output).toBe(out);
    expect(parsed?.elementCount).toBeGreaterThan(0);
    const written = JSON.parse(readFileSync(out, 'utf8')) as { schema?: string; lod?: number };
    expect(written.schema).toBe('ifc-lite-geometry');
    expect(written.lod).toBe(0);
  }, CASE_TIMEOUT_MS);

  it('an --out written before the model is not read as the model (#12144)', async () => {
    outDir = mkdtempSync(join(tmpdir(), 'ifc-lite-lod-'));
    const out = join(outDir, 'first.json');
    await stdoutOf(['--out', out, SAMPLE_IFC, '--level', '0']);
    const written = JSON.parse(readFileSync(out, 'utf8')) as { schema?: string; lod?: number };
    expect(written.lod).toBe(0);
  }, CASE_TIMEOUT_MS);
});
