/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Rust-backed export formats (ifc-lite-export via wasm): OBJ, glTF/GLB,
 * JSON-LD, IFCX, USD, STEP, plus the whole-model energy formats (HBJSON, DFJSON).
 *
 * Loads `@ifc-lite/wasm/extras` directly instead of instantiating the unused
 * core geometry WASM through `GeometryProcessor`, and avoids redundant passes
 * over large text artifacts when debug logging is off.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { ResolvedStepTargetSchema } from '@ifc-lite/data';
import type { GeometryDiagnostics } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  countGlbMeshes,
  countJsonldNodes,
  countObjVertices,
  countStepEntities,
  hasObjVertex,
  hasStepEntity,
  hasUsdMesh,
} from '@ifc-lite/export/artifact-content';
import { getFlag, hasFlag, fatal, writeOutput } from '../output.js';
import { logger } from '../logger.js';

type ExtrasModule = typeof import('@ifc-lite/wasm/extras');

let extrasModulePromise: Promise<ExtrasModule> | null = null;

/** Load and initialize `@ifc-lite/wasm/extras` once per process without loading core WASM. */
async function loadExtrasModule(): Promise<ExtrasModule> {
  if (extrasModulePromise === null) {
    const pending = (async () => {
      const mod = await import('@ifc-lite/wasm/extras');
      const wasmPath = createRequire(import.meta.url).resolve('@ifc-lite/wasm/extras_bg.wasm');
      const wasmBytes = await readFile(wasmPath);
      mod.initSync({ module: wasmBytes });
      return mod;
    })();
    pending.catch(() => {
      if (extrasModulePromise === pending) extrasModulePromise = null;
    });
    extrasModulePromise = pending;
  }
  return extrasModulePromise;
}

function isNoRenderGeometryError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'NO_RENDER_GEOMETRY' || error.message.startsWith('NO_RENDER_GEOMETRY:'))
  );
}

/** Validate an explicit `--schema` flag for STEP/IFC export before reading or writing. */
export async function resolveExportSchemaFlag(args: string[]): Promise<ResolvedStepTargetSchema | undefined> {
  if (!hasFlag(args, '--schema')) return undefined;
  const raw = getFlag(args, '--schema');
  if (raw === undefined) {
    fatal('--schema requires a value: expected IFC2X3, IFC4, IFC4X3 (or IFC4X3_ADD2), or IFC5');
  }
  const { validateStepTargetSchema } = await import('@ifc-lite/data');
  try {
    return validateStepTargetSchema(raw);
  } catch (err) {
    fatal(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Run a render-geometry export. The Rust boundary's `NO_RENDER_GEOMETRY`
 * refusal (#7695) and, as defense-in-depth, an artifact whose `hasContent`
 * check fails become the operator message `emptyMessage`: a zero-mesh file is
 * never written and reported as success. Other failures propagate unchanged.
 */
function refusingEmpty(
  run: () => Uint8Array | null,
  hasContent: (artifact: Uint8Array) => boolean,
  emptyMessage: string,
): Uint8Array | null {
  let out: Uint8Array | null;
  try {
    out = run();
  } catch (err) {
    if (isNoRenderGeometryError(err)) fatal(emptyMessage);
    throw err;
  }
  if (out != null && !hasContent(out)) fatal(emptyMessage);
  return out;
}

function freeExtrasApi(api: { free(): void }): void {
  try {
    api.free();
  } catch {
    // swallow-ok: preserve any unwinding export error after a wasm runtime trap
  }
}

/**
 * Handle `obj | gltf | glb | jsonld | ifcx | usd | step` directly from validated
 * STEP bytes using `@ifc-lite/wasm/extras` (no unused core WASM init).
 */
export async function exportRustFormatBytes(
  format: string,
  args: string[],
  bytes: Uint8Array,
  isolated: Uint32Array | undefined,
  filterActive: boolean,
): Promise<void> {
  const outPath = getFlag(args, '--out');
  // Every isolating format's FIRST line of defence. Each format branch below
  // carries a second, independent one (an artifact-content check, and for GLB
  // the Rust fail-closed error too), so neutering this line still leaves all
  // five failing closed — see `export.zero-match.test.ts`.
  if (filterActive && (!isolated || isolated.length === 0)) {
    fatal('Filter matched 0 entities — nothing to export. Check --type/--storey/--where/--limit.');
  }
  const profileFlag = hasFlag(args, '--profile');
  const tInit = performance.now();
  const extras = await loadExtrasModule();
  const api = new extras.IfcAPI();
  if (profileFlag) {
    process.stderr.write(`profile: wasm init ${(performance.now() - tInit).toFixed(0)}ms\n`);
  }
  const tWork = performance.now();
  // --name-by-global-id names glTF/GLB element nodes (#9011); no other format
  // has nodes to name, so say so rather than silently ignore it.
  if (hasFlag(args, '--name-by-global-id') && format !== 'glb' && format !== 'gltf') {
    logger.warn(`--name-by-global-id applies to --format glb/gltf only; ignored for ${format}`);
  }
  const emptyHidden = new Uint32Array();
  const isolationArg = filterActive ? isolated : undefined;
  const debugEnabled = logger.level() === 'debug';
  try {
    if (format === 'ifcx') {
      const out = api.exportIfcx(bytes, true, false);
      if (out == null) fatal('IFCX export failed (geometry pipeline not initialized)');
      await writeOutput(out, outPath);
    } else if (format === 'usd') {
      // OpenUSD (.usda ASCII) — whole-model Z-up USD stage (geometry-backed).
      const out = refusingEmpty(
        () => api.exportUsd(bytes),
        hasUsdMesh,
        'USD export produced 0 meshes — the model has no exportable render geometry (or geometry production failed).',
      );
      if (out == null) fatal('USD export failed (geometry pipeline not initialized)');
      await writeOutput(out, outPath);
    } else if (format === 'step') {
      const schema = (await resolveExportSchemaFlag(args))?.normalized ?? '';
      const out = api.exportStep(bytes, schema, isolationArg, '');
      if (out == null) fatal('STEP export failed (geometry pipeline not initialized)');
      const stepCount = debugEnabled ? countStepEntities(out) : (hasStepEntity(out) ? 1 : 0);
      if (stepCount === 0) {
        fatal(
          filterActive
            ? 'STEP export produced 0 entities — the matched entities did not survive the export. Check --type/--storey/--where/--limit.'
            : 'STEP export produced 0 entities — the model has no exportable entities (or the export failed).',
        );
      }
      if (debugEnabled) logger.debug(`STEP entities: ${stepCount}`);
      await writeOutput(out, outPath);
    } else if (format === 'jsonld') {
      const out = api.exportJsonld(bytes, '', true, false, false, isolationArg);
      if (out == null) fatal('JSON-LD export failed (geometry pipeline not initialized)');
      const nodeCount = countJsonldNodes(out);
      if (nodeCount === 0) {
        fatal(
          filterActive
            ? 'JSON-LD export produced 0 nodes — the matched entities did not survive the export. Check --type/--storey/--where/--limit.'
            : 'JSON-LD export produced 0 nodes — the model has no exportable entities (or the export failed).',
        );
      }
      if (debugEnabled) logger.debug(`JSON-LD nodes: ${nodeCount}`);
      await writeOutput(out, outPath);
    } else if (format === 'obj') {
      const objEmpty = filterActive
        ? 'OBJ export produced 0 vertices — the matched entities have no exportable render geometry. Check --type/--storey/--where/--limit.'
        : 'OBJ export produced 0 vertices — the model has no exportable render geometry (or geometry production failed).';
      let vertexCount = 0;
      const out = refusingEmpty(
        () => api.exportObj(bytes, true, emptyHidden, isolationArg),
        (artifact) => {
          if (debugEnabled) {
            vertexCount = countObjVertices(artifact);
            return vertexCount > 0;
          }
          return hasObjVertex(artifact);
        },
        objEmpty,
      );
      if (out == null) fatal('OBJ export failed (geometry pipeline not initialized)');
      if (debugEnabled) logger.debug(`OBJ vertices: ${vertexCount}`);
      await writeOutput(out, outPath);
    } else {
      // gltf | glb → binary GLB
      if (!outPath) fatal('--out is required for GLB/glTF export (binary output)');
      const glbEmpty = filterActive
        ? 'GLB export produced 0 meshes — the matched entities have no exportable render geometry. Check --type/--storey/--where/--limit.'
        : 'GLB export produced 0 meshes — the model has no exportable render geometry (or geometry production failed).';
      const nameByGlobalId = hasFlag(args, '--name-by-global-id');
      let meshCount = 0;
      const out = refusingEmpty(
        () => (nameByGlobalId
          ? api.exportGlbNamedByGlobalId(bytes, false, emptyHidden, isolationArg, '', true, false)
          : api.exportGlb(bytes, false, emptyHidden, isolationArg, '', true, false)),
        (artifact) => {
          meshCount = countGlbMeshes(artifact);
          return meshCount > 0;
        },
        glbEmpty,
      );
      if (out == null) fatal('GLB export failed (geometry pipeline not initialized)');
      if (debugEnabled) logger.debug(`GLB meshes: ${meshCount}`);
      await writeFile(outPath, out);
      logger.info(`Written to ${outPath}`);
    }
    if (profileFlag) {
      process.stderr.write(
        `profile: ${format} export ${(performance.now() - tWork).toFixed(0)}ms\n`,
      );
    }
    if (hasFlag(args, '--diagnostics') || debugEnabled) {
      if (format === 'ifcx') {
        logger.info('No geometry diagnostics for ifcx export (no mesh pass).');
      } else {
        try {
          const { formatGeometryReport, NO_DIAGNOSTICS_LINE } = await import('../geometry-report.js');
          const diag = api.diagnoseGeometry(bytes) as GeometryDiagnostics | undefined;
          logger.info(diag ? formatGeometryReport(diag) : NO_DIAGNOSTICS_LINE);
        } catch (err) {
          logger.warn(
            `Geometry diagnostics failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  } finally {
    freeExtrasApi(api);
  }
}

/**
 * Handle `obj | gltf | glb | jsonld | ifcx | usd | step` from an already-parsed
 * `IfcDataStore` (used when entity-isolation filters were active).
 */
export async function exportRustFormat(
  format: string,
  args: string[],
  store: IfcDataStore,
  refs: Array<{ expressId: number }>,
  filterRequested: boolean,
  wholeModelFormat: boolean,
): Promise<void> {
  const filterActive = !wholeModelFormat && filterRequested;
  const isolated = filterActive
    ? new Uint32Array(refs.map((r) => r.expressId))
    : undefined;
  if (filterActive && (!isolated || isolated.length === 0)) {
    fatal('Filter matched 0 entities — nothing to export. Check --type/--storey/--where/--limit.');
  }
  if (store.source.byteLength === 0) throw new Error('Export: the parsed model kept no source bytes');
  const bytes = store.source.materialize();
  await exportRustFormatBytes(format, args, bytes, isolated, filterActive);
}

/**
 * Whole-model HBJSON/DFJSON export directly from validated STEP bytes using
 * `@ifc-lite/wasm/extras`, matching `exportEnergyArtifact` without parsing the
 * model in TypeScript or initializing core WASM.
 */
export async function exportEnergyFormatBytes(
  format: 'hbjson' | 'dfjson',
  bytes: Uint8Array,
  name: string,
  outPath?: string,
): Promise<void> {
  const label = format.toUpperCase();
  if (bytes.byteLength === 0) {
    throw new Error(`${label} export needs the source IFC bytes, which this store did not retain.`);
  }
  const extras = await loadExtrasModule();
  const api = new extras.IfcAPI();
  try {
    if (format === 'dfjson') {
      const text = api.exportDfjson(bytes, name);
      if (text == null) throw new Error('Geometry engine unavailable for DFJSON export.');
      await writeOutput(text, outPath);
      return;
    }
    const result = api.exportHbjsonWithStats(bytes, name) as {
      content: Uint8Array;
      stats: { skipped: number; spaces: number; rooms: number };
    } | null;
    if (result == null) throw new Error('Geometry engine unavailable for HBJSON export.');
    if (result.stats.skipped > 0) {
      logger.warn(
        `HBJSON export: ${result.stats.skipped} of ${result.stats.spaces} IfcSpace skipped as degenerate ` +
          `(malformed footprint / holes / non-extrusion); ${result.stats.rooms} rooms written.`,
      );
    }
    await writeOutput(new TextDecoder().decode(result.content), outPath);
  } finally {
    freeExtrasApi(api);
  }
}
