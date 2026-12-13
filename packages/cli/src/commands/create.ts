/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite create <element-type> [options] --out <file.ifc>
 *
 * Create IFC files programmatically from CLI arguments.
 * Supports all 24+ element types from IfcCreator, plus property sets,
 * quantities, materials, and colors.
 */

import { writeFile } from 'node:fs/promises';
import { IfcCreator } from '@ifc-lite/create';
import {
  numericFlag, orFatal, parseColorArg, parseIntegerText, parseNumberListText, parseNumberText,
} from './number-flags.js';
import { viewerUrl } from '@ifc-lite/viewer-core/url';
import { getFlag, hasFlag, fatal, printJson, positionals, validateViewerPort } from '../output.js';
import { CREATE_NUMBER_FLAGS, CREATE_TEXT_FLAGS, CREATE_VALUE_FLAGS } from './create-flags.js';
import { ELEMENT_TYPES, addElement } from './create-element-dispatch.js';

export { ELEMENT_TYPES, addElement } from './create-element-dispatch.js';

export async function createCommand(args: string[]): Promise<void> {
  const [elementType] = positionals(args, CREATE_VALUE_FLAGS);
  if (!elementType) {
    fatal(`Usage: ifc-lite create <type> [options] --out <file.ifc>\n\nTypes: ${ELEMENT_TYPES.join(', ')}`);
  }

  const outPath = getFlag(args, '--out');
  const viewerPort = validateViewerPort(getFlag(args, '--viewer'));

  const projectName = getFlag(args, '--project') ?? 'CLI Project';
  const storeyName = getFlag(args, '--storey') ?? 'Ground Floor';
  const storeyElevation = orFatal(() => parseNumberText('--elevation', numericFlag(args, '--elevation') ?? '0'));
  const jsonInput = hasFlag(args, '--from-json');
  const jsonOutput = hasFlag(args, '--json');

  const creator = new IfcCreator({ Name: projectName });
  const storey = creator.addIfcBuildingStorey({ Name: storeyName, Elevation: storeyElevation });

  let params: Record<string, unknown>;
  if (jsonInput) {
    let input = '';
    process.stdin.setEncoding('utf-8');
    for await (const chunk of process.stdin) {
      input += chunk;
    }
    params = JSON.parse(input);
  } else {
    params = orFatal(() => parseElementParams(args));
  }

  const elementId = addElement(creator, storey, elementType, params);

  const psetJson = getFlag(args, '--pset');
  if (psetJson) creator.addIfcPropertySet(elementId, JSON.parse(psetJson));

  const qsetJson = getFlag(args, '--qset');
  if (qsetJson) creator.addIfcElementQuantity(elementId, JSON.parse(qsetJson));

  const materialJson = getFlag(args, '--material');
  if (materialJson) creator.addIfcMaterial(elementId, JSON.parse(materialJson));

  const color = orFatal(() => parseColorArg(args));
  if (color) creator.setColor(elementId, 'CustomColor', color);

  const result = creator.toIfc();

  if (outPath) {
    await writeFile(outPath, result.content, 'utf-8');
  }

  let viewerOk = false;
  if (viewerPort) {
    try {
      const resp = await fetch(viewerUrl(viewerPort, '/api/command'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'addGeometry', ifcContent: result.content }),
      });
      if (!resp.ok) {
        process.stderr.write(`Viewer HTTP ${resp.status}: ${resp.statusText}\n`);
      } else {
        const status = (await resp.json()) as { ok: boolean; error?: string };
        if (status.ok) {
          viewerOk = true;
          process.stderr.write(`Streamed to viewer on port ${viewerPort}\n`);
        } else {
          process.stderr.write(`Viewer error: ${status.error}\n`);
        }
      }
    } catch {
      process.stderr.write(`Could not connect to viewer on port ${viewerPort}\n`);
    }
  }

  if (!outPath && !viewerPort) {
    fatal('--out or --viewer is required for create command');
  }
  if (viewerPort && !outPath && !viewerOk) {
    fatal('Failed to stream geometry to viewer (no --out fallback)');
  }

  if (jsonOutput) {
    printJson({
      file: outPath ?? null,
      entityCount: result.stats.entityCount,
      fileSize: result.stats.fileSize,
      entities: result.entities,
      streamedToViewer: viewerOk,
    });
  } else if (outPath) {
    process.stderr.write(`IFC written to ${outPath} (${result.stats.entityCount} entities)\n`);
  }
}

export function parseElementParams(args: string[]): Record<string, unknown> {
  const params: Record<string, unknown> = {};

  for (const flag of CREATE_NUMBER_FLAGS) {
    const val = numericFlag(args, flag);
    if (val != null) params[flagToKey(flag)] = parseNumberText(flag, val);
  }
  for (const flag of CREATE_TEXT_FLAGS) {
    const val = getFlag(args, flag);
    if (val != null) params[flagToKey(flag)] = val;
  }
  if (hasFlag(args, '--is-rectangular')) params.IsRectangular = true;

  const wallId = numericFlag(args, '--wall-id');
  if (wallId !== undefined) params.WallId = parseIntegerText('--wall-id', wallId);

  const start = numericFlag(args, '--start');
  if (start !== undefined) params.Start = parseNumberListText('--start', start);

  const end = numericFlag(args, '--end');
  if (end !== undefined) params.End = parseNumberListText('--end', end);

  const position = numericFlag(args, '--position');
  if (position !== undefined) params.Position = parseNumberListText('--position', position);

  return params;
}

/** Convert --kebab-flag to PascalCase key */
export function flagToKey(flag: string): string {
  return flag.slice(2).split('-').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('');
}
