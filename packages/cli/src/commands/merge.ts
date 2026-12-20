/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite merge <file1.ifc> <file2.ifc> [...] --out <merged.ifc>
 *
 * Merge multiple IFC files into a single file.
 * Spatial hierarchy (sites, buildings, storeys) is unified by name/elevation
 * by default; --merge-sites/--merge-buildings/--merge-storeys override the
 * matching strategy per container type.
 */

import { localModelPath } from '../model-input.js';
import { guardOutputs } from '../same-file.js';
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { loadIfcFile } from '../loader.js';
import { validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import { getFlag, hasFlag, fatal, printJson } from '../output.js';

const UNIT_RECONCILIATION_MODES = ['auto', 'normalize', 'assume-shared'] as const;
type UnitReconciliation = typeof UNIT_RECONCILIATION_MODES[number];

const ROOT_CONTAINER_MODES = ['single', 'by-name'] as const;
type RootContainerMode = typeof ROOT_CONTAINER_MODES[number];

const STOREY_MODES = ['by-name', 'by-elevation', 'by-name-then-elevation'] as const;
type StoreyMode = typeof STOREY_MODES[number];

/** The schemas the conversion pre-check previews; as in MCP model_merge, IFC5 is not previewed. */
const previewed = (v: string | undefined): v is 'IFC2X3' | 'IFC4' | 'IFC4X3' => v === 'IFC2X3' || v === 'IFC4' || v === 'IFC4X3';

export async function mergeCommand(args: string[]): Promise<void> {
  const outPath = getFlag(args, '--out');
  if (!outPath) fatal('--out is required: ifc-lite merge <file1.ifc> <file2.ifc> --out merged.ifc');

  // Read as convert reads it, so a lowercase value is neither passed on nor let past the pre-check (#12710).
  const rawSchema = getFlag(args, '--schema');
  if (hasFlag(args, '--schema') && rawSchema === undefined) {
    fatal('--schema requires a value: one of IFC2X3, IFC4, IFC4X3, IFC5');
  }
  let resolvedSchema: ResolvedStepTargetSchema | undefined;
  if (rawSchema !== undefined) {
    try {
      resolvedSchema = validateStepTargetSchema(rawSchema);
    } catch {
      fatal('--schema must be one of: IFC2X3, IFC4, IFC4X3, IFC5 (or a standard _ADD/_TC/_RC revision such as IFC4X3_ADD2)');
    }
  }
  const schema = resolvedSchema?.family;
  const jsonOutput = hasFlag(args, '--json');

  // How to reconcile models whose length unit differs from the first file's.
  // 'auto' (default) federates them as separate projects; 'normalize' rescales
  // them into the first file's unit for one single-unit project; 'assume-shared'
  // forces one project without rescaling.
  const unitReconciliation = (getFlag(args, '--unit-reconciliation') ?? 'auto') as UnitReconciliation;
  if (!UNIT_RECONCILIATION_MODES.includes(unitReconciliation)) {
    fatal(`--unit-reconciliation must be one of: ${UNIT_RECONCILIATION_MODES.join(', ')}`);
  }

  // How IfcSite/IfcBuilding/IfcBuildingStorey are matched across models
  // (mirrors IfcOpenShell/BlenderBIM's "Merge Projects" recipe). Omitted keeps
  // MergedExporter's pre-existing combined heuristic. getFlag() returns
  // undefined both when a flag is absent AND when it's the last arg with no
  // value, so check presence separately — otherwise `merge a.ifc b.ifc --out
  // x.ifc --merge-sites` (trailing, valueless) would silently fall back to
  // the default instead of erroring.
  if (hasFlag(args, '--merge-sites') && getFlag(args, '--merge-sites') === undefined) {
    fatal(`--merge-sites requires a value: one of ${ROOT_CONTAINER_MODES.join(', ')}`);
  }
  const mergeSitesFlag = getFlag(args, '--merge-sites') as RootContainerMode | undefined;
  if (mergeSitesFlag !== undefined && !ROOT_CONTAINER_MODES.includes(mergeSitesFlag)) {
    fatal(`--merge-sites must be one of: ${ROOT_CONTAINER_MODES.join(', ')}`);
  }
  if (hasFlag(args, '--merge-buildings') && getFlag(args, '--merge-buildings') === undefined) {
    fatal(`--merge-buildings requires a value: one of ${ROOT_CONTAINER_MODES.join(', ')}`);
  }
  const mergeBuildingsFlag = getFlag(args, '--merge-buildings') as RootContainerMode | undefined;
  if (mergeBuildingsFlag !== undefined && !ROOT_CONTAINER_MODES.includes(mergeBuildingsFlag)) {
    fatal(`--merge-buildings must be one of: ${ROOT_CONTAINER_MODES.join(', ')}`);
  }
  if (hasFlag(args, '--merge-storeys') && getFlag(args, '--merge-storeys') === undefined) {
    fatal(`--merge-storeys requires a value: one of ${STOREY_MODES.join(', ')}`);
  }
  const mergeStoreysFlag = getFlag(args, '--merge-storeys') as StoreyMode | undefined;
  if (mergeStoreysFlag !== undefined && !STOREY_MODES.includes(mergeStoreysFlag)) {
    fatal(`--merge-storeys must be one of: ${STOREY_MODES.join(', ')}`);
  }

  // Leave out spatial containers the merge finds holding nothing — the step of
  // the "Merge Projects" recipe the matching flags above do not cover (#3643).
  const dropEmptyContainers = hasFlag(args, '--drop-empty-containers');

  // Collect all positional args as input files
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('-')) {
      if (
        args[i] === '--out' || args[i] === '--schema' || args[i] === '--unit-reconciliation' ||
        args[i] === '--merge-sites' || args[i] === '--merge-buildings' || args[i] === '--merge-storeys'
      ) i++; // skip value
      continue;
    }
    files.push(args[i]);
  }

  if (files.length < 2) fatal('At least 2 IFC files are required for merge');
  guardOutputs(files.map(localModelPath), { '--out': outPath });

  process.stderr.write(`Loading ${files.length} files...\n`);

  // Dynamic import to avoid loading the exporter unless needed
  const { MergedExporter, analyzeConversionLoss } = await import('@ifc-lite/export');
  const target = schema ?? 'IFC4';
  // A model in another schema is converted on the way in: the pre-check MCP model_merge runs, so a type the
  // merge cannot convert is refused by name before anything is written (#12710), and before the rest is
  // parsed. MergedExporter runs no source pre-pass (#12692).
  const models = [];
  for (let i = 0; i < files.length; i++) {
    const store = await loadIfcFile(files[i]);
    const name = basename(files[i]);
    models.push({ id: `model-${i}`, name, dataStore: store });
    process.stderr.write(`  Loaded ${files[i]} (${store.entityCount} entities)\n`);
    const from = store.schemaVersion;
    if (from === target || !previewed(from) || !previewed(target)) continue;
    const loss = analyzeConversionLoss(store, from, target, { sourcePrePasses: false });
    for (const line of loss.describe()) process.stderr.write(`  ${name} (${from} to ${target}): ${line}\n`);
    if (loss.hasBlocking) {
      fatal(`Cannot merge ${name} into ${target}: some of its entity types have no ${target} representation and can be ` +
        'neither dropped nor replaced (see the entries logged above).');
    }
  }

  const exporter = new MergedExporter(models);
  const result = exporter.export({
    schema: (resolvedSchema?.normalized ?? target) as 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
    unitReconciliation,
    mergeSites: mergeSitesFlag,
    mergeBuildings: mergeBuildingsFlag,
    mergeStoreys: mergeStoreysFlag,
    dropEmptyContainers,
  });

  await writeFile(outPath, result.content, 'utf-8');

  if (jsonOutput) {
    printJson({
      file: outPath,
      modelCount: result.stats.modelCount,
      totalEntityCount: result.stats.totalEntityCount,
      fileSize: result.stats.fileSize,
      federatedModelCount: result.stats.federatedModelCount,
      normalizedModelCount: result.stats.normalizedModelCount,
      droppedContainerCount: result.stats.droppedContainerCount,
      warnings: result.stats.warnings,
    });
  } else {
    process.stderr.write(`Merged ${result.stats.modelCount} models → ${outPath} (${result.stats.totalEntityCount} entities)\n`);
    if (result.stats.normalizedModelCount > 0) {
      process.stderr.write(`Normalized ${result.stats.normalizedModelCount} model(s) into the first file's unit\n`);
    }
    if (result.stats.droppedContainerCount > 0) {
      process.stderr.write(`Dropped ${result.stats.droppedContainerCount} empty spatial container(s)\n`);
    }
    for (const warning of result.stats.warnings) {
      process.stderr.write(`Warning: ${warning}\n`);
    }
  }
}
