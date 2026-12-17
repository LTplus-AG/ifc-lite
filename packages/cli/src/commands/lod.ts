/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite lod <file.ifc> --level 0|1 [options]
 *
 * Generate lightweight LOD artifacts from an IFC file.
 */

import { guardOutputs } from '../same-file.js';
import { writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { generateLod0, generateLod1 } from '@ifc-lite/export';
import { getFlag, hasFlag, fatal, printJson, writeOutput, routeConsoleDiagnosticsToStderr, positionals } from '../output.js';
import { localModelPath, readModelInput } from '../model-input.js';

type LodLevel = '0' | '1';

function inferMetaPath(outPath: string): string {
  const ext = extname(outPath);
  if (!ext) return `${outPath}.json`;
  return `${outPath.slice(0, -ext.length)}.lod1.json`;
}

function parseLevel(value: string | undefined): LodLevel {
  const level = value ?? '1';
  if (level !== '0' && level !== '1') {
    fatal(`Invalid --level "${level}". Supported levels: 0, 1`);
  }
  return level;
}

/** Flags that take a value: the value is never the model path (`--out x.ifc m.ifc`). */
const LOD_VALUE_FLAGS = new Set(['--level', '--meta', '--out']);

export async function lodCommand(args: string[]): Promise<void> {
  // stdout carries this command's payload, so redirect console diagnostics
  // BEFORE the first parse/geometry init (see the function's own docstring).
  routeConsoleDiagnosticsToStderr();
  const [filePath] = positionals(args, LOD_VALUE_FLAGS);
  if (!filePath) {
    fatal('Usage: ifc-lite lod <file.ifc> --level 0|1 [--out file] [--meta file] [--json]');
  }

  const level = parseLevel(getFlag(args, '--level'));
  const outPath = getFlag(args, '--out');
  const metaPath = getFlag(args, '--meta');
  const jsonOutput = hasFlag(args, '--json');

  const resolvedMetaPath = level === '1' && outPath ? metaPath ?? inferMetaPath(outPath) : undefined;
  guardOutputs([localModelPath(filePath)], { '--out': outPath, '--meta': resolvedMetaPath });
  const input = (await readModelInput(filePath)).bytes;
  const bytes = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;

  if (level === '0') {
    const lod0 = await generateLod0(bytes);
    const content = JSON.stringify(lod0, null, 2);

    if (outPath) await writeOutput(content, outPath);
    else process.stdout.write(content + '\n');

    // Without --out the LOD0 document itself is stdout's JSON; a second
    // summary document after it would make the stream unparseable.
    if (jsonOutput && outPath) {
      printJson({
        level: 0,
        file: filePath,
        output: outPath,
        elementCount: lod0.elements.length,
      });
    } else {
      process.stderr.write(`Generated LOD0 for ${lod0.elements.length} elements\n`);
    }
    return;
  }

  if (!outPath || resolvedMetaPath === undefined) {
    fatal('--out is required for LOD1 output');
  }

  const result = await generateLod1(bytes);

  await writeFile(outPath, result.glb);
  await writeFile(resolvedMetaPath, JSON.stringify(result.meta, null, 2), 'utf-8');

  if (jsonOutput) {
    printJson({
      level: 1,
      file: filePath,
      output: outPath,
      meta: resolvedMetaPath,
      status: result.meta.status,
      failedElements: result.meta.failedElements.length,
    });
  } else {
    process.stderr.write(
      `Generated LOD1 GLB → ${outPath} (${result.meta.status}, ${result.meta.failedElements.length} failed elements)\n`,
    );
    process.stderr.write(`Generated LOD1 metadata → ${resolvedMetaPath}\n`);
  }
}
