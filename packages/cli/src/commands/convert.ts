/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite convert <file.ifc|file.ifcx|file.ags> [--schema IFC4X3] [--ifcx-mode embed|products] [--ifcx-geometry stored|solids] [--crs CRS] [--diameter M] --out <output.ifc>
 *
 * Convert an IFC file between schema versions (IFC2X3, IFC4, IFC4X3, IFC5)
 * or convert AGS 4 ground investigation data into an IFC4X3 file.
 * Use --ifcx-mode products for IFCX product types, ports and typed properties.
 */

import { guardOutputs, isSameFile } from '../same-file.js';
import { sanitizeTerminalText } from '../git/errors.js';
import { writeFile } from 'node:fs/promises';
import { localModelPath, readModelInput } from '../model-input.js';
import { loadIfcBytes } from '../loader.js';
import { getFlag, hasFlag, fatal, printJson, positionals, splitInlineValues } from '../output.js';
import { exportParametricIfcx, type ParametricIfcxExportResult } from '@ifc-lite/create';
import { fileSchemaIdentifier, validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import {
  Ifc5Exporter,
  StepExporter,
  analyzeConversionLoss,
  exportIfcxToStep,
  type Ifc5GeoreferenceLeftOut,
  type Ifc5LeftOutElement,
  type Ifc5LeftOutProperty,
  type Ifc5LeftOutQuantity,
  type IfcSchemaVersion,
} from '@ifc-lite/export';
import { loadEvaluator } from '../param/evaluator.js';
import { MAX_BYTES } from '../param/evaluate.js';
import { IfcxIntakeError, ifcxParamEvaluator, parseIfcxJson, readIfcxStack, type IfcxFile } from '@ifc-lite/ifcx';
import {
  checkAgs4LocalSize,
  hasAgsExtension,
  isLocalAgs4File,
  runAgs4Convert,
  shouldConvertAsAgs4,
} from './convert-ags4.js';

/** Why a quantity is not among the IFC5 attributes (#14955). */
const QUANTITY_REASONS: Record<Ifc5LeftOutQuantity['reason'], string> = {
  'no-official-name': 'IFC5 has no official name for it',
  'name-taken': 'another value has the same name',
  'unknown-unit': 'its unit is not known',
  'not-writable': 'its name or value cannot be written',
  grouped: 'it groups other quantities, and IFCX has no form for that',
  unreadable: 'the model has no readable value for it',
};

/** Why a property is not among the IFC5 attributes (#14990). */
const PROPERTY_REASONS: Record<Ifc5LeftOutProperty['reason'], string> = {
  'unknown-unit': 'its unit is not known',
  'not-writable': 'its value would lose a unit or a part of it',
  'other-meaning': 'its official IFC5 name stands for something else',
};

/** Flags that take a value: the value is never the model path (`--out x.ifc m.ifc`). */
const CONVERT_VALUE_FLAGS = new Set(['--out', '--schema', '--crs', '--diameter', '--ifcx-mode', '--ifcx-geometry']);

function startsWithJsonObject(bytes: Uint8Array): boolean {
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d) i++;
  return bytes[i] === 0x7b;
}

function decodeStrictUtf8(bytes: Uint8Array): string {
  const view = typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer
    ? new Uint8Array(bytes)
    : bytes;
  return new TextDecoder('utf-8', { fatal: true }).decode(view);
}

/** Validate the document before passing it through or handing it to the product writer. */
function parseIfcx(bytes: Uint8Array, filePath: string): IfcxFile {
  let parsed: { header?: { ifcxVersion?: unknown }; data?: unknown };
  try {
    [parsed] = readIfcxStack([{ content: bytes, label: `IFCX file ${filePath}` }],
      ({ content }) => parseIfcxJson(decodeStrictUtf8(content)) as typeof parsed);
  } catch (err) {
    if (err instanceof IfcxIntakeError) fatal(err.message);
    fatal(`Invalid IFCX file ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const version = parsed?.header?.ifcxVersion;
  const validNodes = Array.isArray(parsed?.data) && parsed.data.every(
    (node) => node && typeof node === 'object' && typeof (node as { path?: unknown }).path === 'string'
      && (node.attributes == null || (typeof node.attributes === 'object' && !Array.isArray(node.attributes))),
  );
  if (typeof version !== 'string' || !version.toLowerCase().includes('ifcx') || !validNodes) {
    fatal(`Invalid IFCX file ${filePath}: missing header.ifcxVersion or valid data array.`);
  }
  return parsed as IfcxFile;
}

export async function convertCommand(rawArgs: string[]): Promise<void> {
  const args = splitInlineValues(rawArgs, [...CONVERT_VALUE_FLAGS]);
  const ifcxMode = getFlag(args, '--ifcx-mode');
  if (hasFlag(args, '--ifcx-mode')) {
    if (ifcxMode !== 'embed' && ifcxMode !== 'products') fatal('--ifcx-mode must be embed or products');
    if (args.indexOf('--ifcx-mode') !== args.lastIndexOf('--ifcx-mode')) fatal('Pass --ifcx-mode only once');
  }
  const geometry = getFlag(args, '--ifcx-geometry');
  if (hasFlag(args, '--ifcx-geometry')) {
    if (geometry !== 'stored' && geometry !== 'solids') fatal('--ifcx-geometry must be stored or solids');
    if (args.indexOf('--ifcx-geometry') !== args.lastIndexOf('--ifcx-geometry')) fatal('Pass --ifcx-geometry only once');
    if (ifcxMode !== 'products') fatal('--ifcx-geometry needs --ifcx-mode products');
  }
  const [filePath] = positionals(args, CONVERT_VALUE_FLAGS);
  if (!filePath) fatal('Usage: ifc-lite convert <file.ifc|file.ifcx|file.ags> [--schema IFC4X3] [--ifcx-mode embed|products] [--ifcx-geometry stored|solids] [--crs CRS] [--diameter M] --out output.ifc');

  const crsFlag = getFlag(args, '--crs');
  if (hasFlag(args, '--crs') && (crsFlag === undefined || crsFlag.trim() === '' || crsFlag.startsWith('-'))) {
    fatal('--crs requires a CRS identifier (e.g. --crs EPSG:27700)');
  }
  const diameterRaw = getFlag(args, '--diameter');
  let diameterMeters: number | undefined;
  if (hasFlag(args, '--diameter')) {
    const trimmed = diameterRaw?.trim() ?? '';
    if (trimmed === '' || (trimmed.startsWith('-') && Number.isNaN(Number(trimmed)))) {
      fatal('--diameter requires a positive number in metres (e.g. --diameter 0.15)');
    }
    diameterMeters = Number(trimmed);
    if (!Number.isFinite(diameterMeters) || diameterMeters <= 0) {
      fatal(`Invalid --diameter: "${diameterRaw}" (must be a positive finite number in metres)`);
    }
  }
  const noRebase = hasFlag(args, '--no-rebase');

  const local = localModelPath(filePath) !== undefined;
  const ags4Input = local ? await isLocalAgs4File(filePath) : hasAgsExtension(filePath);

  const hasSchemaFlag = hasFlag(args, '--schema');
  const targetSchema = getFlag(args, '--schema');
  let resolvedTarget: ResolvedStepTargetSchema | undefined;
  if (targetSchema) {
    try {
      resolvedTarget = validateStepTargetSchema(targetSchema);
    } catch (err) {
      fatal(`Invalid schema: ${targetSchema}. ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (!ags4Input) {
    fatal('--schema is required (IFC2X3, IFC4, IFC4X3, IFC5)');
  } else if (hasSchemaFlag) {
    fatal('--schema requires a value (IFC4X3)');
  }

  const outPath = getFlag(args, '--out');
  if (!outPath || (ifcxMode && outPath.startsWith('--'))) fatal('--out is required for convert command');

  const jsonOutput = hasFlag(args, '--json');
  // Only IFC5 can be a byte-preserving pass-through. Every other target
  // can reject an alias before reading a potentially large model.
  if (local && resolvedTarget?.family !== 'IFC5') guardOutputs([filePath], { '--out': outPath });
  if (local && ags4Input) await checkAgs4LocalSize(filePath);

  process.stderr.write(`Loading ${filePath}...\n`);
  const input = await readModelInput(filePath);

  if (shouldConvertAsAgs4(filePath, input.bytes)) {
    if (ifcxMode) fatal('--ifcx-mode needs an IFCX file');
    if (resolvedTarget && resolvedTarget.family !== 'IFC4X3') {
      fatal(`AGS 4 conversion outputs IFC4X3; pass --schema IFC4X3 or omit --schema (got ${resolvedTarget.family}).`);
    }
    await runAgs4Convert({
      bytes: input.bytes,
      sourceFileName: input.name,
      outPath,
      crsName: crsFlag?.trim(),
      defaultDiameterMeters: diameterMeters,
      rebaseCoordinates: noRebase ? false : undefined,
      jsonOutput,
    });
    return;
  }

  if (!resolvedTarget) fatal('--schema is required (IFC2X3, IFC4, IFC4X3, IFC5)');
  if (crsFlag !== undefined || diameterMeters !== undefined || noRebase) {
    fatal('--crs, --diameter, and --no-rebase are only supported when converting AGS 4 files.');
  }

  const targetSchemaVersion: IfcSchemaVersion = resolvedTarget.family;
  const isIfcx = startsWithJsonObject(input.bytes);
  if (ifcxMode && !isIfcx) fatal('--ifcx-mode needs an IFCX file');
  if (local && targetSchemaVersion === 'IFC5' && !isIfcx) guardOutputs([filePath], { '--out': outPath });

  if (ifcxMode === 'products') {
    // The product writer chooses a fixed STEP revision for each family.
    if ((targetSchemaVersion !== 'IFC4' && targetSchemaVersion !== 'IFC4X3')
      || resolvedTarget.token !== fileSchemaIdentifier(targetSchemaVersion)) {
      fatal('--ifcx-mode products writes IFC4 or IFC4X3');
    }
    const document = parseIfcx(input.bytes, filePath);
    let result: ParametricIfcxExportResult;
    try {
      const evaluator = geometry === 'solids' ? ifcxParamEvaluator(await loadEvaluator(), MAX_BYTES) : undefined;
      result = await exportParametricIfcx([document], { schema: targetSchemaVersion, evaluator });
    } catch (err) {
      fatal(sanitizeTerminalText(`Cannot convert ${filePath} to ${targetSchemaVersion}: ${err instanceof Error ? err.message : String(err)}`));
    }
    // Unfinished checks also report geometryNotVerified. Only the verifier
    // knows which warnings identify a missing or mismatched shape.
    const shapeError = Symbol.for('ifc-lite.ifcx.storedShapeError');
    for (const issue of result.issues) {
      if (issue.code !== 'geometryNotVerified') continue;
      const reason: unknown = Reflect.get(issue, shapeError);
      if (typeof reason === 'string') {
        fatal(sanitizeTerminalText(`${reason} at ${issue.path}. Regenerate the stored geometry and try again.`));
      }
    }
    const warnings = result.issues.map(({ effect, path, message }) => `${effect} ${path}: ${message}`);
    await writeFile(outPath, result.content);
    emitResult(outPath, 'IFC5', targetSchemaVersion, Buffer.byteLength(result.content), [],
      jsonOutput ? warnings : warnings.map(sanitizeTerminalText), jsonOutput);
    return;
  }

  let stepBytes = input.bytes;
  let sourceSchema: IfcSchemaVersion | undefined;
  let extraWarnings: string[] = [];

  if (isIfcx) {
    if (targetSchemaVersion === 'IFC5') {
      parseIfcx(input.bytes, filePath);
      // A validated IFCX pass-through already has the requested bytes. Do
      // not truncate the original, including through another link (#13789).
      if (!local || !isSameFile(filePath, outPath)) await writeFile(outPath, input.bytes);
      emitResult(outPath, 'IFC5', 'IFC5', input.bytes.byteLength, [], [], jsonOutput);
      return;
    }

    process.stderr.write(`Converting IFC5 (IFCX) → ${targetSchemaVersion}...\n`);
    let reconstructed;
    try {
      // Only native IFCX needs a new IFC4 header. Reconstruct STEP provenance
      // in its original family before deciding whether a conversion is needed.
      reconstructed = exportIfcxToStep(input.bytes, {
        nativeSchema: resolvedTarget.family === 'IFC4' ? resolvedTarget.normalized : undefined,
      });
    } catch (err) {
      fatal(`Cannot convert ${filePath} to ${targetSchemaVersion}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (reconstructed.targetSchema === targetSchemaVersion) {
      await writeFile(outPath, reconstructed.content);
      emitResult(outPath, 'IFC5', targetSchemaVersion, reconstructed.content.byteLength, [], reconstructed.stats.warnings, jsonOutput);
      return;
    }
    stepBytes = reconstructed.encoding === 'latin1'
      ? Buffer.from(Buffer.from(reconstructed.content).toString('latin1'), 'utf8')
      : reconstructed.content;
    sourceSchema = reconstructed.targetSchema;
    extraWarnings = reconstructed.stats.warnings;
  }

  const store = await loadIfcBytes(stepBytes, input.label);
  const resolvedSource = sourceSchema ?? (store.schemaVersion ?? 'IFC4') as IfcSchemaVersion;

  if (targetSchemaVersion === 'IFC5') {
    process.stderr.write(`Converting ${resolvedSource} → IFC5 (IFCX)...\n`);
    let result;
    try {
      result = new Ifc5Exporter(store).export({
        preserveStep: true,
        onlyKnownProperties: false,
        prettyPrint: stepBytes.byteLength < 4_000_000,
      });
    } catch (err) {
      fatal(`Cannot convert ${filePath} to IFC5: ${err instanceof Error ? err.message : String(err)}`);
    }
    const { leftOutElements, groupMembersLeftOut } = result.stats;
    const warnings = [
      ...(leftOutElements.length ? [openingsWarning(leftOutElements)] : []),
      ...(groupMembersLeftOut.length ? [groupsWarning(groupMembersLeftOut)] : []),
      ...result.stats.georeferencingLeftOut.map(georeferencingWarning),
      ...result.stats.unrepresentedPropertySets.map((u) => `Property set "${u.psetName}" on #${u.entityId} has no native IFC5 properties (preserved in STEP provenance).`),
      ...result.stats.propertyCollisions.map((c) => `Property "${c.propertyName}" on #${c.entityId} collided across ${c.psetNames.join(', ')}${c.valueLost ? ' (value overwritten)' : ''}.`),
      ...result.stats.roundedIntegers.map((r) => `Integer "${r.propertyName}" of ${r.psetName} on #${r.entityId} is beyond 2^53${r.valueLost ? ' and was written rounded' : ': the file has every digit, but a reader that parses JSON numbers as doubles rounds it'}.`),
      ...result.stats.quantitiesLeftOut.map((q) => q.warning ?? `Quantity "${q.quantityName}" of "${q.setName}" on #${q.entityId} is not among the IFC5 attributes: ${QUANTITY_REASONS[q.reason]} (preserved in STEP provenance).`),
      ...result.stats.propertiesLeftOut.map((p) => `Property "${p.propertyName}" of "${p.setName}" on #${p.entityId} is not among the IFC5 attributes: ${PROPERTY_REASONS[p.reason]} (preserved in STEP provenance).`),
    ];
    const content = Buffer.from(result.content, 'utf-8');
    await writeFile(outPath, content);
    emitResult(outPath, resolvedSource, 'IFC5', content.byteLength, [], warnings, jsonOutput);
    return;
  }

  if (!isIfcx) {
    process.stderr.write(`Converting ${resolvedSource} → ${targetSchemaVersion}...\n`);
  }

  // Computed before attempting the export (#4206): a store-level classification
  // of what every entity TYPE present will become, so a type this schema pair
  // cannot represent at all is reported by name and express id instead of
  // surfacing as an uncaught exception from the middle of `exportToStep` —
  // `analyzeConversionLoss` never throws and always covers the whole file.
  const lossReport = analyzeConversionLoss(store, resolvedSource, targetSchemaVersion);
  for (const line of lossReport.describe()) process.stderr.write(`  ${line}\n`);

  if (lossReport.hasBlocking) {
    fatal(
      `Cannot convert ${filePath} to ${targetSchemaVersion}: it contains entity types with no ${targetSchemaVersion} ` +
      'representation that are not IfcRoot subtypes, so they can neither be dropped nor replaced with a placeholder ' +
      '(see the entries logged above). Remove them before targeting this schema.',
    );
  }

  // `exportToStep` returns only the string, so the exporter's `stats.warnings`
  // (a value it kept or left unset because the target schema has none) would be
  // dropped; `anonymize` and `merge` print theirs, and so does this.
  const result = new StepExporter(store).export({
    schema: resolvedTarget.normalized,
    preserveSource: true,
  });
  const content = result.content;
  const warnings = [...extraWarnings, ...result.stats.warnings];

  await writeFile(outPath, content);

  emitResult(
    outPath,
    isIfcx ? 'IFC5' : resolvedSource,
    targetSchemaVersion,
    content.byteLength,
    lossReport.entries.map((e) => ({
      type: e.sourceType,
      targetType: e.targetType,
      kind: e.kind,
      count: e.count,
      expressIds: e.expressIds,
      droppedAttributes: e.droppedAttributes,
      recordGroups: e.recordGroups,
    })),
    warnings,
    jsonOutput,
  );
}

/** How many left out elements a warning names; it always gives the full number. */
const NAMED_ELEMENTS = 10;

const namesOf = (elements: readonly Pick<Ifc5LeftOutElement, 'entityId' | 'name'>[]): string =>
  elements.slice(0, NAMED_ELEMENTS).map(({ entityId, name }) => (name ? `"${name}" (#${entityId})` : `#${entityId}`)).join(', ')
  + (elements.length > NAMED_ELEMENTS ? ` and ${elements.length - NAMED_ELEMENTS} more` : '');

function groupsWarning(groups: Parameters<typeof namesOf>[0]): string {
  return `IFCX cannot state what belongs to a group that is no system (preserved in STEP provenance), so ${groups.length} `
    + `${groups.length === 1 ? 'group has' : 'groups have'} no members in the file: ${namesOf(groups)}.`;
}

const GEOREFERENCING_REASONS: Record<Exclude<Ifc5GeoreferenceLeftOut['reason'], 'notCarried'>, (named: string, value: string) => string> = {
  epsgCode: (_, value) => `the name of the coordinate reference system has to hold one EPSG code and is ${JSON.stringify(value)}`,
  geographic: (_, value) => `IFCX holds no coordinates in degrees, and ${JSON.stringify(value)} is a geographic system`,
  mapUnit: (_, value) => `the map unit${value && ` ${JSON.stringify(value)}`} cannot be converted to metres`,
  incomplete: (named) => `the file does not state ${named}`,
  invalid: (named) => `IFCX does not allow the value of ${named}`,
  factors: (named) => `IFCX has one scale, and ${named} differ`,
  recordEdits: () => 'its records were edited',
};

function georeferencingWarning({ reason, attributes, value = '' }: Ifc5GeoreferenceLeftOut): string {
  const named = attributes.join(', ');
  return reason === 'notCarried' ? `IFCX has no place for ${named} of the coordinate reference system (preserved in STEP provenance).`
    : `The georeferencing is not written (preserved in STEP provenance): ${GEOREFERENCING_REASONS[reason](named, value)}.`;
}

/** A conversion of a whole model leaves out openings only (see `Ifc5LeftOutElement`). */
function openingsWarning(openings: readonly Ifc5LeftOutElement[]): string {
  return `${openings.length} ${openings.length === 1 ? 'opening is' : 'openings are'} not written as ${openings.length === 1 ? 'an element of its own' : 'elements of their own'}`
    + ` (preserved in STEP provenance): ${namesOf(openings)}.`;
}

function emitResult(
  outPath: string,
  sourceSchema: IfcSchemaVersion,
  targetSchema: IfcSchemaVersion,
  fileSize: number,
  lossReport: unknown[],
  warnings: string[],
  jsonOutput: boolean,
): void {
  if (jsonOutput) {
    printJson({ file: outPath, sourceSchema, targetSchema, fileSize, lossReport, warnings });
  } else {
    process.stderr.write(`Converted to ${outPath} (${targetSchema})\n`);
    for (const warning of warnings) process.stderr.write(`Warning: ${warning}\n`);
  }
}
