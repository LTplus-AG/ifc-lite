/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Model transforms that write a new IFC file: merge, schema convert, raw STEP
 * subset extraction and anonymized subset export. Each is a thin wrapper over
 * the `@ifc-lite/export` function the CLI command of the same name calls.
 * One default differs on purpose: `model_merge` keeps the first model's schema
 * where `ifc-lite merge` writes IFC4. Geometry transforms (simplify, LOD)
 * live in `transform-mesh.ts`.
 */

import { constants as bufferConstants } from 'node:buffer';
import {
  analyzeConversionLoss,
  buildSubset,
  StepExporter,
  MergedExporter,
  parseStep,
  selectSubsetSeeds,
  SubsetSelectionError,
  serializeSubset,
} from '@ifc-lite/export';
import type { Tool } from './types.js';
import { fmtInt, listAllowedModelIds, okResult } from './util.js';
import { exportWarnings, withIfcBytes } from './export-source.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { resolveSafePath } from '../safe-path.js';
import { loadIfcModelFromBytes } from '../loader.js';
import { modelAnonymize } from './transform-anonymize.js';
import { meshTransformTools } from './transform-mesh.js';
import {
  FILE_WRITE_ANNOTATIONS,
  fileOutputSchema,
  EDIT_WARNINGS,
  invalid,
  lossEntryRow,
  nonBlank,
  schemaOf,
  requireNoPendingEdits,
  requireSourceBytes,
  refuseSourceIdsWhilePending,
  resolveStepModel,
  isStepModel,
  withIfcPrefix,
  stringList,
  writeTransformOutput,
  unsupported,
} from './transform-schema.js';

const ROOT_MODES = ['single', 'by-name'];
const STOREY_MODES = ['by-name', 'by-elevation', 'by-name-then-elevation'];

const modelMerge: Tool = {
  name: 'model_merge',
  title: 'Merge models',
  description:
    'Merge, federate or combine two or more loaded models into one IFC file. Sites, buildings and storeys are unified by name and elevation unless overridden; models with lengths, angles, areas or volumes in another unit become separate projects unless `unit_reconciliation` says otherwise.',
  scope: 'export',
  annotations: FILE_WRITE_ANNOTATIONS,
  inputSchema: {
    type: 'object',
    properties: {
      model_ids: { type: 'array', items: { type: 'string' }, minItems: 2, description: 'Models to merge, in order; the first sets the unit and project. Default: every loaded STEP model, each of which must have no unsaved edits.' },
      file_path: { type: 'string', description: 'Output .ifc path, inside the allowed paths.' },
      schema: { type: 'string', enum: ['IFC2X3', 'IFC4', 'IFC4X3'], description: 'Output schema. Default: the first model\'s. Models in another schema are converted, the loss reported in warnings.' },
      unit_reconciliation: { type: 'string', enum: ['auto', 'normalize', 'assume-shared'], description: 'auto: federate other-unit models as separate projects; normalize: rescale into the first model\'s unit; assume-shared: one project, no rescale.' },
      merge_sites: { type: 'string', enum: ROOT_MODES, description: 'How IfcSite is matched across models.' },
      merge_buildings: { type: 'string', enum: ROOT_MODES, description: 'How IfcBuilding is matched across models.' },
      merge_storeys: { type: 'string', enum: STOREY_MODES, description: 'How IfcBuildingStorey is matched across models.' },
      drop_empty_containers: { type: 'boolean', description: 'Leave out spatial containers that hold nothing after the merge.' },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
  outputSchema: fileOutputSchema({
    modelCount: { type: 'integer' },
    totalEntityCount: { type: 'integer' },
    federatedModelCount: { type: 'integer' },
    normalizedModelCount: { type: 'integer' },
    droppedContainerCount: { type: 'integer' },
    warnings: { type: 'array', items: { type: 'string' } },
  }),
  async handler(input, ctx) {
    // Default: every loaded STEP model the token may access (IFC5 models cannot be merged).
    const ids = (input.model_ids as string[] | undefined)
      ?? listAllowedModelIds(ctx).filter((id) => { const m = ctx.registry.get(id); return m !== null && isStepModel(m); });
    if (new Set(ids).size !== ids.length) throw invalid('model_ids lists a model more than once.');
    if (ids.length < 2) throw invalid(`model_merge needs at least 2 models; ${ids.length} given or loaded.`);
    const models = ids.map((id) => resolveStepModel(ctx, id, 'model_merge'));
    const filePath = await resolveSafePath(input.file_path, ctx, 'write');
    // After the await: an edit queued while it ran must still refuse the call.
    for (const m of models) {
      requireNoPendingEdits(m, 'model_merge');
      // MergedExporter skips a model with no source bytes; refuse rather than merge fewer than asked.
      requireSourceBytes(m, 'model_merge');
    }
    // Default: the first model's schema, so a merge never converts unasked.
    const schema = (input.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | undefined)
      ?? (schemaOf(models[0]) as 'IFC2X3' | 'IFC4' | 'IFC4X3');
    // A model in another schema is converted on the way in: same pre-check as model_convert (#4206).
    const conversionWarnings: string[] = [];
    for (const m of models) {
      const from = schemaOf(m);
      if (from === schema) continue;
      const loss = analyzeConversionLoss(m.store, from, schema, { sourcePrePasses: false }); // MergedExporter runs none (#12611)
      if (loss.hasBlocking) {
        throw unsupported(`Cannot merge '${m.id}' into ${schema}: some of its entity types have no ${schema} representation and can be neither dropped nor replaced.`, { modelId: m.id, lossReport: loss.entries.map(lossEntryRow) });
      }
      for (const line of loss.describe()) conversionWarnings.push(`${m.id} (${from} to ${schema}): ${line}`);
    }
    const exporter = new MergedExporter(models.map((m) => ({ id: m.id, name: m.name, dataStore: m.store })));
    const result = exporter.export({
      schema,
      unitReconciliation: input.unit_reconciliation as 'auto' | 'normalize' | 'assume-shared' | undefined,
      mergeSites: input.merge_sites as 'single' | 'by-name' | undefined,
      mergeBuildings: input.merge_buildings as 'single' | 'by-name' | undefined,
      mergeStoreys: input.merge_storeys as 'by-name' | 'by-elevation' | 'by-name-then-elevation' | undefined,
      dropEmptyContainers: input.drop_empty_containers === true,
    });
    await writeTransformOutput(ctx, models, filePath, result.content, undefined, () => {
      for (const model of models) requireNoPendingEdits(model, 'model_merge');
    });
    const s = { ...result.stats, warnings: [...conversionWarnings, ...result.stats.warnings] };
    return okResult(
      `Merged ${s.modelCount} models into ${filePath} (${fmtInt(s.totalEntityCount)} entities).` +
        (s.warnings.length > 0 ? ` Warnings: ${s.warnings.join('; ')}` : ''),
      {
        filePath,
        bytes: s.fileSize,
        modelCount: s.modelCount,
        totalEntityCount: s.totalEntityCount,
        federatedModelCount: s.federatedModelCount,
        normalizedModelCount: s.normalizedModelCount,
        droppedContainerCount: s.droppedContainerCount,
        warnings: s.warnings,
      },
    );
  },
};

const modelConvert: Tool = {
  name: 'model_convert',
  title: 'Convert schema version',
  description:
    'Write the model and pending edits in the target IFC schema. Reports conversions and losses. Refuses types the target cannot represent or drop.',
  scope: 'export',
  annotations: FILE_WRITE_ANNOTATIONS,
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Model to convert; optional when one model is loaded.' },
      schema: { type: 'string', enum: ['IFC2X3', 'IFC4', 'IFC4X3'], description: 'Target schema.' },
      file_path: { type: 'string', description: 'Output .ifc path, inside the allowed paths.' },
    },
    required: ['schema', 'file_path'],
    additionalProperties: false,
  },
  outputSchema: fileOutputSchema({
    sourceSchema: { type: 'string' },
    targetSchema: { type: 'string' },
    lossReport: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          targetType: { type: ['string', 'null'] },
          kind: { type: 'string' },
          count: { type: 'integer' },
          droppedAttributes: { type: 'array', items: { type: 'string' }, description: 'Attributes the target schema has no slot for.' },
          recordGroups: { type: 'array', description: 'When records of this type convert to different targets: one row per target.', items: { type: 'object' } },
        },
      },
    },
    converted: { type: 'array', description: 'Lossless type changes in lossReport row format.', items: { type: 'object' } },
    warnings: EDIT_WARNINGS,
  }),
  async handler(input, ctx) {
    const m = resolveStepModel(ctx, input.model_id as string | undefined, 'model_convert');
    const target = input.schema as 'IFC2X3' | 'IFC4' | 'IFC4X3';
    const source = schemaOf(m);
    const filePath = await resolveSafePath(input.file_path, ctx, 'write');
    // Pending edits are baked, and a model that kept no source bytes is re-read,
    // so the loss check and the export both see the records that get written.
    const baked = m.backend.hasPendingChanges() || m.store.source.byteLength === 0
      ? await withIfcBytes(m, async (bytes, warnings) => ({ ...await loadIfcModelFromBytes(bytes, m.name), warnings }))
      : undefined;
    try {
      const store = baked?.store ?? m.store;
      // Same pre-check as `ifc-lite convert` (#4206): a type the target cannot
      // represent is reported by name instead of throwing mid-export.
      const loss = analyzeConversionLoss(store, source, target);
      if (loss.hasBlocking) {
        throw unsupported(`Cannot convert to ${target}: some entity types have no ${target} representation and are not IfcRoot subtypes, so they can be neither dropped nor replaced.`, { lossReport: loss.entries.map(lossEntryRow) });
      }
      // Bytes, not a decoded string: no V8 string-length limit on large models.
      const { content, stats } = new StepExporter(store).export({ schema: target });
      await writeTransformOutput(ctx, [m], filePath, content);
      const bytes = content.length;
      const described = loss.describe();
      const reported = exportWarnings([...baked?.warnings ?? [], ...stats.warnings]);
      return okResult(
        `Converted ${source} to ${target}: wrote ${fmtInt(bytes)} bytes to ${filePath}.` +
          (described.length > 0 ? `\n${described.join('\n')}` : '') + reported.text,
        {
          filePath,
          bytes,
          sourceSchema: source,
          targetSchema: target,
          lossReport: loss.entries.map(lossEntryRow),
          converted: loss.converted.map(lossEntryRow),
          ...reported.fields,
        },
      );
    } finally {
      baked?.backend.dispose();
    }
  },
};

const modelExtract: Tool = {
  name: 'model_extract',
  title: 'Extract entities to a standalone IFC',
  description:
    'Extract a standalone IFC from the union of selectors. Keeps referenced records, hosted openings and fillers, spatial ancestors, project context and attached metadata including materials, property/quantity sets, types and documents. Extraction is not redaction. Use model_anonymize and inspect before sharing. Unsaved edits cause reserialization.',
  scope: 'export',
  annotations: FILE_WRITE_ANNOTATIONS,
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Source model; optional when one model is loaded.' },
      file_path: { type: 'string', description: 'Output .ifc path, inside the allowed paths.' },
      global_ids: { ...stringList, description: 'Products by GlobalId.' },
      express_ids: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Entities by express id in the source file.' },
      types: { ...stringList, description: 'Every entity of these IFC types, subtypes included (IfcWall selects IfcWallStandardCase).' },
      storeys: { ...stringList, description: 'The storey plus its elements: those contained in it or in a space it aggregates (openings and parts follow their host), and unassigned elements placed under it. Token: GlobalId, #id, or exact Name (else LongName); a bare number is a storey id first, a Name otherwise, refused when it is both.' },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
  outputSchema: fileOutputSchema({ seedCount: { type: 'integer' }, instanceCount: { type: 'integer' }, warnings: EDIT_WARNINGS }),
  async handler(input, ctx) {
    const m = resolveStepModel(ctx, input.model_id as string | undefined, 'model_extract');
    const filePath = await resolveSafePath(input.file_path, ctx, 'write');
    const globalIds = nonBlank(input.global_ids as string[] | undefined);
    const expressIds = (input.express_ids as number[] | undefined) ?? [];
    const types = nonBlank(input.types as string[] | undefined).map(withIfcPrefix);
    const storeys = ((input.storeys as unknown[] | undefined) ?? []).filter(
      (token): token is string => typeof token === 'string' && token.trim().length > 0,
    );
    if (expressIds.length > 0) refuseSourceIdsWhilePending(m, 'express_ids');
    const pendingEdits = m.backend.hasPendingChanges();
    if (storeys.some((s) => /^#\d+$/.test(s.trim()))) refuseSourceIdsWhilePending(m, 'A storey given as a number');
    if (globalIds.length + expressIds.length + types.length + storeys.length === 0) {
      throw invalid('Select something: global_ids, express_ids, types or storeys.');
    }
    return withIfcBytes(m, async (bytes, warnings) => {
      if (bytes.byteLength >= bufferConstants.MAX_STRING_LENGTH) {
        throw unsupported(`The model is too large to extract from (${fmtInt(bytes.byteLength)} bytes, over the V8 string limit).`);
      }
      // latin1 is a lossless byte<->char bijection, so raw high bytes in the
      // source round-trip unchanged (same as the CLI).
      const parsed = parseStep(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'));
      if (pendingEdits && storeys.some((token) => {
        const id = token.trim();
        return /^\d+$/.test(id) && parsed.instances.get(parsed.guidToId.get(id) ?? -1)?.type !== 'IFCBUILDINGSTOREY';
      })) {
        throw invalid('A numeric storey selector with unsaved edits must be an exact storey GlobalId.');
      }
      let seeds: Set<number>;
      // GlobalIds resolve as GlobalIds only, never as a digit string read as an express id.
      const unknown = globalIds.find((g) => !parsed.guidToId.has(g));
      if (unknown !== undefined) throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: `GlobalId not found in model: ${unknown}` });
      const products = [...globalIds.map((g) => `#${parsed.guidToId.get(g)}`), ...expressIds.map((id) => `#${id}`)];
      try {
        // Each type and storey must contribute, or a typo hides behind another selector's matches.
        seeds = selectSubsetSeeds(parsed, { products, types, storeys, requireEachMatch: true, schemaVersion: schemaOf(m) });
      } catch (err) {
        if (!(err instanceof SubsetSelectionError)) throw err;
        if (err.kind === 'invalid') throw invalid(err.message);
        throw new ToolExecutionError({ code: ToolErrorCode.ENTITY_NOT_FOUND, message: err.message });
      }
      const subset = buildSubset(seeds, parsed);
      const out = Buffer.from(serializeSubset(subset, parsed), 'latin1');
      await writeTransformOutput(ctx, [m], filePath, out);
      const reported = exportWarnings(warnings);
      return okResult(
        `Extracted ${seeds.size} selected entities into ${subset.keep.size} instances: ${filePath}.${reported.text}`,
        { filePath, bytes: out.length, seedCount: seeds.size, instanceCount: subset.keep.size, ...reported.fields },
      );
    });
  },
};

/** Every file-writing model transform: merge, convert, extract, anonymize, simplify, LOD. */
export const transformTools: Tool[] = [modelMerge, modelConvert, modelExtract, modelAnonymize, ...meshTransformTools];
