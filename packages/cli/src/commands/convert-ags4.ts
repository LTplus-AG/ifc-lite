/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AGS 4 ground investigation -> IFC4X3 adapter for `ifc-lite convert`.
 *
 * Keeps `convert.ts` concise while reusing the single shared `@ifc-lite/create`
 * converter (`ags4ToIfc`).
 */

import { open, stat, writeFile } from 'node:fs/promises';
import {
  Ags4Error,
  DEFAULT_AGS4_LIMITS,
  ags4ToIfc,
  type Ags4ToIfcOptions,
  type Ags4ToIfcResult,
} from '@ifc-lite/create';
import { fatal, printJson } from '../output.js';

/** Escape C0/DEL/C1 terminal control characters before writing untrusted AGS 4 strings to stderr. */
function sanitizeTerminalText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code === 0x0a) return '\\n';
    if (code === 0x0d) return '\\r';
    if (code === 0x09) return '\\t';
    return `\\x${code.toString(16).padStart(2, '0')}`;
  });
}

/** True when a path ends with `.ags` (case-insensitive). */
export function hasAgsExtension(filePath: string): boolean {
  return /\.ags$/i.test(filePath.trim());
}

/** True when the leading bytes look like an AGS 4 `"GROUP",` record. */
export function looksLikeAgs4Content(bytes: Uint8Array): boolean {
  let offset = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (
    offset < bytes.length
    && (bytes[offset] === 0x20 || bytes[offset] === 0x09 || bytes[offset] === 0x0a || bytes[offset] === 0x0d)
  ) {
    offset += 1;
  }
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(offset, offset + 16));
  return /^"GROUP"\s*,/i.test(head);
}

/** Bytes read to recognise a local file; leading blank lines are skipped within it. */
const AGS4_SNIFF_BYTES = 4096;

/**
 * True when a local path is AGS 4 by extension or by its first bytes. Reads
 * only the head of the file, so the size limit can apply before a full read.
 */
export async function isLocalAgs4File(filePath: string): Promise<boolean> {
  if (hasAgsExtension(filePath)) return true;
  try {
    // Reading the head of a pipe would consume it for the real read later.
    if (!(await stat(filePath)).isFile()) return false;
    const handle = await open(filePath, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(AGS4_SNIFF_BYTES), 0, AGS4_SNIFF_BYTES, 0);
      return looksLikeAgs4Content(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    // swallow-ok: missing or unreadable file surfaces through readModelInput
    return false;
  }
}

/** Decide whether `convert` should route this input through the AGS 4 converter. */
export function shouldConvertAsAgs4(filePath: string, bytes: Uint8Array): boolean {
  return hasAgsExtension(filePath) || looksLikeAgs4Content(bytes);
}

/** Check local AGS 4 file size before reading it into memory. */
export async function checkAgs4LocalSize(filePath: string): Promise<void> {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    // swallow-ok: missing or unreadable file surfaces through readModelInput
    return;
  }
  if (info.size > DEFAULT_AGS4_LIMITS.maxBytes) {
    fatal(
      `AGS 4 input "${filePath}" (${info.size} bytes) exceeds limit of ${DEFAULT_AGS4_LIMITS.maxBytes} bytes`,
    );
  }
}

export interface RunAgs4ConvertParams {
  bytes: Uint8Array;
  sourceFileName: string;
  outPath: string;
  crsName?: string;
  defaultDiameterMeters?: number;
  rebaseCoordinates?: boolean;
  jsonOutput: boolean;
}

/** Convert AGS 4 bytes to IFC4X3, write `--out`, and emit CLI summary or JSON report. */
export async function runAgs4Convert(params: RunAgs4ConvertParams): Promise<void> {
  const options: Ags4ToIfcOptions = {
    sourceFileName: params.sourceFileName,
    ...(params.crsName ? { crs: { Name: params.crsName } } : {}),
    ...(params.defaultDiameterMeters !== undefined ? { defaultDiameterMeters: params.defaultDiameterMeters } : {}),
    ...(params.rebaseCoordinates !== undefined ? { rebaseCoordinates: params.rebaseCoordinates } : {}),
  };

  let result: Ags4ToIfcResult;
  try {
    result = ags4ToIfc(params.bytes, options);
  } catch (err) {
    if (err instanceof Ags4Error) {
      fatal(`Cannot convert AGS 4 file "${sanitizeTerminalText(params.sourceFileName)}" [${err.code}]: ${sanitizeTerminalText(err.message)}`);
    }
    fatal(`Cannot convert AGS 4 file "${sanitizeTerminalText(params.sourceFileName)}": ${sanitizeTerminalText(err instanceof Error ? err.message : String(err))}`);
  }

  const outBytes = Buffer.from(result.content, 'utf-8');
  await writeFile(params.outPath, outBytes);

  if (params.jsonOutput) {
    printJson({
      file: params.outPath,
      sourceFormat: 'AGS4',
      targetSchema: result.schema,
      fileSize: outBytes.byteLength,
      coverage: result.coverage,
      crs: result.crs,
      unusedGroups: result.unusedGroups,
      warnings: result.warnings,
    });
    return;
  }

  const { coverage } = result;
  process.stderr.write(
    `Converted AGS 4 -> ${params.outPath} (${result.schema}): `
    + `${coverage.boreholes} borehole(s), ${coverage.strata} stratum(s), `
    + `${coverage.samples} sample(s), ${coverage.tests} test(s), `
    + `${coverage.waterStrikes} water strike(s), ${coverage.waterPipes} monitoring pipe(s), ${coverage.waterMonitoring} monitoring reading(s)\n`,
  );
  if (result.crs) {
    process.stderr.write(
      `CRS: ${sanitizeTerminalText(result.crs.Name)} (origin E=${result.crs.Eastings}, N=${result.crs.Northings}, H=${result.crs.OrthogonalHeight})\n`,
    );
  }
  for (const unused of result.unusedGroups) {
    process.stderr.write(`Unused group: ${sanitizeTerminalText(unused.group)} (${unused.rowCount} row(s)) — ${sanitizeTerminalText(unused.reason)}\n`);
  }
  for (const warning of result.warnings) {
    if (warning.code === 'AGS4_UNUSED_GROUPS') continue;
    process.stderr.write(`Warning [${warning.code}]: ${sanitizeTerminalText(warning.message)}\n`);
  }
}
