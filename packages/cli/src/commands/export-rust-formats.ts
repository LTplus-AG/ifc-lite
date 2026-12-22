/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Rust-backed export formats (ifc-lite-export via wasm): OBJ, glTF/GLB,
 * JSON-LD, IFCX, USD, STEP. Split out of export.ts (#4047) — this is the one
 * cohesive block that shares the wasm GeometryProcessor bootstrap, the
 * isolation-set / filter-matched-zero handling, and the opt-in geometry
 * diagnostics pass.
 */

import { writeFile } from 'node:fs/promises';
import { validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import { GeometryProcessor, isNoRenderGeometryError } from '@ifc-lite/geometry';
import {
  countGlbMeshes,
  countJsonldNodes,
  countObjVertices,
  countStepEntities,
  countUsdMeshes,
  exportRustArtifact,
} from '@ifc-lite/export';
import { getFlag, hasFlag, fatal, writeOutput } from '../output.js';
import { logger } from '../logger.js';
import { formatGeometryReport, NO_DIAGNOSTICS_LINE } from '../geometry-report.js';
import type { IfcDataStore } from '@ifc-lite/parser';

/** Validate an explicit `--schema` flag for STEP/IFC export before reading or writing. */
export function resolveExportSchemaFlag(args: string[]): ResolvedStepTargetSchema | undefined {
  if (!hasFlag(args, '--schema')) return undefined;
  const raw = getFlag(args, '--schema');
  if (raw === undefined) {
    fatal('--schema requires a value: expected IFC2X3, IFC4, IFC4X3 (or IFC4X3_ADD2), or IFC5');
  }
  try {
    return validateStepTargetSchema(raw);
  } catch (err) {
    fatal(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Resolve the raw IFC bytes (the parsed store source, never a second read) plus a
 * one-shot wasm GeometryProcessor for the Rust-backed exporters (OBJ / glTF / JSON-LD).
 *
 * Every Rust exporter below takes the WHOLE file, so the source is genuinely
 * materialised here (#2183). It is handed back rather than scoped through a
 * callback because the caller is one `switch` arm of a single CLI invocation
 * that also runs the optional diagnostics pass over the same bytes; the buffer
 * dies with the command.
 */
async function rustExportContext(
  store: IfcDataStore,
): Promise<{ bytes: Uint8Array; gp: GeometryProcessor }> {
  if (store.source.byteLength === 0) throw new Error('Export: the parsed model kept no source bytes');
  const bytes = store.source.materialize();
  const gp = new GeometryProcessor();
  try {
    await gp.init();
    await gp.ensureExtras();
  } catch (err) {
    gp.dispose();
    throw err;
  }
  return { bytes, gp };
}

/**
 * Run a render-geometry export. The Rust boundary's `NO_RENDER_GEOMETRY`
 * refusal (#7695) and, as defense-in-depth, an artifact whose `count` is 0
 * become the operator message `emptyMessage`: a zero-mesh file is never
 * written and reported as success. A header-only OBJ or a mesh-less USD stage
 * is never zero bytes, so `count` (not size) is the content signal. Other
 * failures propagate unchanged.
 */
function refusingEmpty(
  run: () => Uint8Array | null,
  count: (artifact: Uint8Array) => number,
  emptyMessage: string,
): Uint8Array | null {
  let out: Uint8Array | null;
  try {
    out = run();
  } catch (err) {
    if (isNoRenderGeometryError(err)) fatal(emptyMessage);
    throw err;
  }
  if (out != null && count(out) === 0) fatal(emptyMessage);
  return out;
}

/**
 * Handle the `obj | gltf | glb | jsonld | ifcx | usd | step` export formats.
 * Whole-model formats (ifcx/usd) never isolate, so filters were skipped by the
 * caller and must not gate the export here — only the isolating formats treat
 * a filter as active.
 */
export async function exportRustFormat(
  format: string,
  args: string[],
  store: IfcDataStore,
  refs: Array<{ expressId: number }>,
  filterRequested: boolean,
  wholeModelFormat: boolean,
): Promise<void> {
  const outPath = getFlag(args, '--out');
  const filterActive = !wholeModelFormat && filterRequested;
  const isolated = filterActive
    ? new Uint32Array(refs.map((r) => r.expressId))
    : new Uint32Array();
  // Every isolating format's FIRST line of defence. Each format branch below
  // carries a second, independent one (an artifact-content check, and for GLB
  // the Rust fail-closed error too), so neutering this line still leaves all
  // five failing closed — see `export.zero-match.test.ts`. Both are needed:
  // the Rust exporters used to read an empty isolation set as "export
  // everything", so a filter that matched nothing silently dumped the whole
  // model. Fail loudly instead — the user asked for a subset and got zero
  // matches.
  if (filterActive && isolated.length === 0) {
    fatal('Filter matched 0 entities — nothing to export. Check --type/--storey/--where/--limit.');
  }
  // --profile: attribute wall-time between the per-invocation wasm
  // bootstrap (GeometryProcessor init) and the export itself - the
  // fixed-overhead split the throughput plan needs for tiny inputs.
  const profileFlag = hasFlag(args, '--profile');
  const tInit = performance.now();
  const { bytes, gp } = await rustExportContext(store);
  if (profileFlag) {
    process.stderr.write(`profile: wasm init ${(performance.now() - tInit).toFixed(0)}ms\n`);
  }
  const tWork = performance.now();
  // --name-by-global-id names glTF/GLB element nodes (#9011); no other format
  // has nodes to name, so say so rather than silently ignore it.
  if (hasFlag(args, '--name-by-global-id') && format !== 'glb' && format !== 'gltf') {
    logger.warn(`--name-by-global-id applies to --format glb/gltf only; ignored for ${format}`);
  }
  try {
    if (format === 'ifcx') {
      const out = gp.exportIfcx(bytes);
      if (out == null) fatal('IFCX export failed (geometry pipeline not initialized)');
      await writeOutput(out as Uint8Array, outPath);
    } else if (format === 'usd') {
      // OpenUSD (.usda ASCII) — whole-model Z-up USD stage (geometry-backed).
      const out = refusingEmpty(
        () => gp.exportUsd(bytes),
        countUsdMeshes,
        'USD export produced 0 meshes — the model has no exportable render geometry (or geometry production failed).',
      );
      if (out == null) fatal('USD export failed (geometry pipeline not initialized)');
      await writeOutput(out, outPath);
    } else if (format === 'step') {
      // Rust faithful re-serialization (+ reference-closed subset when filtered).
      const schema = resolveExportSchemaFlag(args)?.normalized ?? '';
      // `isolated` is empty-but-active only when a filter matched nothing
      // (rejected above); an inactive filter must pass `undefined` to
      // exportStep, not an empty Uint32Array — the wasm boundary now treats an
      // explicit empty array as "isolation active, matches nothing" (#4659),
      // and would fail-close every unfiltered export otherwise.
      const out = gp.exportStep(bytes, schema, filterActive ? isolated : undefined);
      if (out == null) fatal('STEP export failed (geometry pipeline not initialized)');
      // Defense-in-depth mirroring the OBJ/GLB guards below: the STEP writer
      // always regenerates a valid ISO-10303-21 header, so a file with an
      // empty DATA; section is still hundreds of non-zero bytes and a size
      // check cannot see it. Entity count is the content signal.
      if (countStepEntities(out as Uint8Array) === 0) {
        fatal(
          filterActive
            ? 'STEP export produced 0 entities — the matched entities did not survive the export. Check --type/--storey/--where/--limit.'
            : 'STEP export produced 0 entities — the model has no exportable entities (or the export failed).',
        );
      }
      logger.debug(`STEP entities: ${countStepEntities(out as Uint8Array)}`);
      await writeOutput(out as Uint8Array, outPath);
    } else if (format === 'jsonld') {
      // Same null-vs-empty contract as `exportStep` above (#4659).
      const out = exportRustArtifact(gp, 'jsonld', bytes, filterActive ? isolated : undefined);
      if (out == null) fatal('JSON-LD export failed (geometry pipeline not initialized)');
      // Defense-in-depth: a JSON-LD document with an empty `@graph` still
      // carries its `@context`, so it is neither zero bytes nor invalid JSON.
      // Node count is the content signal.
      if (countJsonldNodes(out as Uint8Array) === 0) {
        fatal(
          filterActive
            ? 'JSON-LD export produced 0 nodes — the matched entities did not survive the export. Check --type/--storey/--where/--limit.'
            : 'JSON-LD export produced 0 nodes — the model has no exportable entities (or the export failed).',
        );
      }
      logger.debug(`JSON-LD nodes: ${countJsonldNodes(out as Uint8Array)}`);
      await writeOutput(out as Uint8Array, outPath);
    } else if (format === 'obj') {
      // `isolated` is empty-but-active only when a filter matched nothing
      // (rejected above); an inactive filter must pass `undefined` to
      // exportObj, not an empty Uint32Array — the wasm boundary now treats
      // an explicit empty array as "isolation active, matches nothing"
      // (the OBJ twin of #4328/#4364), and would fail-close every
      // unfiltered export otherwise.
      const objEmpty = filterActive
        ? 'OBJ export produced 0 vertices — the matched entities have no exportable render geometry. Check --type/--storey/--where/--limit.'
        : 'OBJ export produced 0 vertices — the model has no exportable render geometry (or geometry production failed).';
      const out = refusingEmpty(
        () => exportRustArtifact(gp, 'obj', bytes, filterActive ? isolated : undefined),
        countObjVertices,
        objEmpty,
      );
      if (out == null) fatal('OBJ export failed (geometry pipeline not initialized)');
      logger.debug(`OBJ vertices: ${countObjVertices(out as Uint8Array)}`);
      await writeOutput(out as Uint8Array, outPath);
    } else {
      // gltf | glb → binary GLB
      if (!outPath) fatal('--out is required for GLB/glTF export (binary output)');
      const glbEmpty = filterActive
        ? 'GLB export produced 0 meshes — the matched entities have no exportable render geometry. Check --type/--storey/--where/--limit.'
        : 'GLB export produced 0 meshes — the model has no exportable render geometry (or geometry production failed).';
      // `isolated` is empty-but-active only when a filter matched nothing
      // (rejected above); an inactive filter must pass `undefined` to
      // exportGlb, not an empty Uint32Array — the wasm boundary now treats
      // an explicit empty array as "isolation active, matches nothing"
      // (#4328), and would fail-close every unfiltered export otherwise.
      // --name-by-global-id: one node per element, named by its GlobalId, with
      // its parts as children (#9011). Off by default; the output is unchanged.
      const nameByGlobalId = hasFlag(args, '--name-by-global-id');
      const out = refusingEmpty(
        () => exportRustArtifact(gp, 'glb', bytes, filterActive ? isolated : undefined, nameByGlobalId),
        countGlbMeshes,
        glbEmpty,
      );
      if (out == null) fatal('GLB export failed (geometry pipeline not initialized)');
      logger.debug(`GLB meshes: ${countGlbMeshes(out as Uint8Array)}`);
      await writeFile(outPath, out as Uint8Array);
      logger.info(`Written to ${outPath}`);
    }
    if (profileFlag) {
      process.stderr.write(
        `profile: ${format} export ${(performance.now() - tWork).toFixed(0)}ms\n`,
      );
    }
    // Opt-in geometry summary (--diagnostics, or implied by --verbose):
    // reuses the gp/bytes already in scope. This is a second geometry pass
    // (the export bindings do not return diagnostics yet), so it only runs
    // when asked for; the renderer is shared with diagnose-geometry.
    if (hasFlag(args, '--diagnostics') || logger.level() === 'debug') {
      if (format === 'ifcx') {
        logger.info('No geometry diagnostics for ifcx export (no mesh pass).');
      } else {
        // Best-effort: the export already succeeded; a diagnostics failure
        // must not turn it into a command failure.
        try {
          const diag = gp.diagnoseGeometry(bytes);
          logger.info(diag ? formatGeometryReport(diag) : NO_DIAGNOSTICS_LINE);
        } catch (err) {
          logger.warn(
            `Geometry diagnostics failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  } finally {
    gp.dispose();
  }
}
