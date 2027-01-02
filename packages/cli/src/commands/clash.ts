/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite clash <file.ifc> [options]
 *
 * Detect geometric clashes between elements in an IFC model. Meshes the model
 * headlessly, maps it to representation-agnostic clash elements, then runs the
 * clash engine with either a single ad-hoc rule (--a/--b) or the standard
 * discipline matrix (--matrix). Results print as a concise human summary or
 * machine-readable JSON, and can be exported as a BCF archive (--bcf) or as a
 * flat CSV table with both elements' GlobalIds per row (--csv, #3944).
 */

import { localModelPath } from '../model-input.js';
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHeadlessContext } from '../loader.js';
import { getFlag, hasFlag, fatal, printJson, routeConsoleDiagnosticsToStderr, positionals } from '../output.js';
import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';
import { assertParsedEntities, getModelNotEvaluated, IfcInputError, type IfcDataStore, type NotEvaluatedEntry } from '@ifc-lite/parser';
import {
  createClashEngine,
  groupClashes,
  isClusterGroupingIneffective,
  classifyRuleCoverage,
  ruleHadNoMatch,
  type Clash,
  sortClashes,
  type ClashResult,
} from '@ifc-lite/clash';
import { elementsFromStep } from '@ifc-lite/clash/step';
import { createBCFFromClashResult } from '@ifc-lite/clash/bcf';
import { writeBCF } from '@ifc-lite/bcf';
import { writeClashCsv } from './clash-csv.js';
import { buildRules, parseGroupBy, parseMode, parseNumberFlag } from './clash-args.js';
import { guardOutputs, isSameFile } from '../same-file.js';

/** Maximum number of clashes embedded in --json output before truncation. */
const JSON_CLASH_CAP = 1000;
/** Maximum number of clash rows shown in the human summary. */
const HUMAN_CLASH_CAP = 20;

/**
 * Order clashes worst-first before capping.
 *
 * Both cap sites below print a "top N" list, but the engine hands back
 * `result.clashes` in `byKeyThenRule` grouping order — so slicing it directly
 * showed an ARBITRARY N, not the worst N, and a run with more than the cap hid
 * its deepest penetrations behind shallow ones. The MCP `clash_check` tool had
 * already hit this and grown its own local sort; the viewer's panel uses
 * `sortClashes` from `@ifc-lite/clash`. This routes all three through that one
 * helper so "top N" means the same N rows on every surface.
 */
export function worstFirst(clashes: readonly Clash[]): Clash[] {
  return sortClashes(clashes, 'distance');
}

/**
 * Meshes plus the frame they are in. The mesher shifts large coordinates
 * towards the origin, so clash bounds are render-frame values; the frame is
 * what turns them back into world coordinates for BCF (#4879).
 */
interface MeshedModel {
  meshes: MeshData[];
  coordinateInfo: CoordinateInfo | undefined;
}

/**
 * Mesh a model once and cache the meshes by model id so repeated clash runs
 * within a single process never re-mesh the same file.
 */
const meshCache = new Map<string, MeshedModel>();

let sharedProcessor: GeometryProcessor | undefined;

async function getProcessor(): Promise<GeometryProcessor> {
  if (!sharedProcessor) {
    const processor = new GeometryProcessor();
    await processor.init();
    sharedProcessor = processor;
  }
  return sharedProcessor;
}

/**
 * Mesh the whole model from the parsed `store.source` bytes: the bytes the
 * loader already read (or pulled from a registry), never a second read.
 */
async function meshModel(store: IfcDataStore, modelId: string): Promise<MeshedModel> {
  const cached = meshCache.get(modelId);
  if (cached) return cached;

  const mesh = async (bytes: Uint8Array): Promise<MeshedModel> => {
    const processor = await getProcessor();
    const result = await processor.process(bytes);
    return { meshes: result.meshes, coordinateInfo: result.coordinateInfo };
  };

  // The wasm mesher is a genuine whole-file consumer, so the source is
  // materialised — but scoped, so the buffer cannot outlive the mesh pass
  // (only the meshes are cached).
  if (store.source.byteLength === 0) throw new Error(`${modelId}: the parsed model kept no source bytes to mesh`);
  const meshed = await store.source.withMaterializedAsync(mesh);
  meshCache.set(modelId, meshed);
  return meshed;
}

/**
 * One clash as a human-readable row.
 *
 * A penetration whose `distanceKind` is `'estimate'` was read off the element
 * AABBs, not measured on the meshes, so it is printed as an approximation and
 * labelled. Calling it a flat "penetration" is the overclaim this label exists
 * to stop: for stacked layers that number is a box dimension, and it can equal
 * an element's own thickness. Exported for direct unit testing.
 */
export function formatClashRow(clash: Clash): string {
  const aName = clash.a.name ? `${clash.a.tag} "${clash.a.name}"` : clash.a.tag;
  const bName = clash.b.name ? `${clash.b.tag} "${clash.b.name}"` : clash.b.tag;
  // Absent `distanceKind` means "unknown provenance" (a clash rehydrated from
  // a pre-label run, or a producer that has not been updated yet), never
  // "measured" — so only an explicit 'mesh' renders unqualified.
  const estimated = clash.distanceKind !== 'mesh';
  const distance = clash.distance < 0
    ? `penetration ${estimated ? '~' : ''}${Math.abs(clash.distance).toFixed(3)}m${estimated ? ' (AABB estimate)' : ''}`
    : `gap ${clash.distance.toFixed(3)}m`;
  return `  [${clash.severity}] ${aName} x ${bName} (${clash.status}, ${distance})`;
}

/**
 * Rule ids whose selectors matched nothing to compare (on either side) in
 * THIS model, described by WHICH side(s) were empty — never blames "the
 * matrix" when the run had no matrix to blame (the default `--a`/`--b` path
 * has exactly one hand-built rule; only `--matrix` runs the discipline
 * matrix).
 */
function emptyRuleDescriptions(result: ClashResult): string[] {
  const rules = new Map(result.rulesRun.map((r) => [r.id, r]));
  return (result.ruleCoverage ?? [])
    .filter(ruleHadNoMatch)
    .map((c) => {
      const rule = rules.get(c.rule);
      if (!rule) return c.rule;
      const emptySides: string[] = [];
      if (c.matchedA === 0) emptySides.push(`selector A ("${rule.a}")`);
      if (c.matchedB === 0) emptySides.push(`selector B ("${rule.b}")`);
      const sides = emptySides.length > 0 ? emptySides.join(' and ') : 'a selector';
      return `"${rule.name}": ${sides} matched 0 elements`;
    });
}

/**
 * Case (c) from the design: distinguish "ran and found zero" from "no rule
 * matched anything, so the check never really ran". Reported as a warning,
 * never as an error — zero clashes is a legitimate outcome, this only says
 * which kind of zero it is. See {@link classifyRuleCoverage}.
 *
 * `isMatrix` gates the matrix-specific wording: the discipline matrix
 * (`--matrix`) runs many rules and its "no-match" case really does mean the
 * matrix as a whole never ran. The default `--a`/`--b` path builds exactly
 * one ad-hoc rule — when that rule's selector matches nothing on one side
 * (e.g. `--a IfcWall --b IfcRoof` on a model with no roofs), the OTHER side
 * still matched and no matrix was ever involved, so the message must name
 * the empty selector instead of claiming the matrix didn't run.
 */
function printCoverageWarning(result: ClashResult, isMatrix: boolean): void {
  const outcome = classifyRuleCoverage(result);
  if (outcome === 'no-match') {
    if (isMatrix) {
      process.stdout.write(
        `\n  WARNING: none of the ${result.rulesRun.length} rule(s) matched any elements in this model.\n` +
          `  The clash matrix did NOT run — "${result.summary.total} clashes" means nothing was checked,\n` +
          `  not that the model is clean. This matrix is shaped for MEP/HVAC/electrical/fire coordination;\n` +
          `  it may simply not describe this model's disciplines (e.g. an infrastructure model).\n` +
          `  Empty rules: ${emptyRuleDescriptions(result).join(', ')}\n`,
      );
    } else {
      process.stdout.write(
        `\n  WARNING: ${emptyRuleDescriptions(result).join(', ')} — no comparison ran, so\n` +
          `  "${result.summary.total} clashes" means nothing was checked, not that the model is clean.\n`,
      );
    }
  } else if (outcome === 'partial') {
    process.stdout.write(
      `\n  Note: ${emptyRuleDescriptions(result).length} of ${result.rulesRun.length} rule(s) never ran a ` +
        `comparison: ${emptyRuleDescriptions(result).join(', ')}\n`,
    );
  }
}

function printHumanSummary(result: ClashResult, isMatrix: boolean): void {
  const { summary } = result;
  process.stdout.write(`\n  Clash Detection Results\n`);
  process.stdout.write(`  -----------------------\n`);
  process.stdout.write(`  Total clashes: ${summary.total}\n`);
  process.stdout.write(`  By severity:   critical ${summary.bySeverity.critical}, major ${summary.bySeverity.major}, minor ${summary.bySeverity.minor}, info ${summary.bySeverity.info}\n`);

  if (result.truncated) {
    process.stdout.write(`  Truncated:     ${result.truncated.reason} (${result.truncated.droppedPairs} pairs dropped)\n`);
  }

  if (result.notEvaluated?.length) {
    process.stdout.write(`  Could not be checked completely:\n`);
    for (const entry of result.notEvaluated) {
      const target = entry.expressId === null ? '' : `#${entry.expressId}: `;
      process.stdout.write(`    - ${target}${entry.reason}\n`);
    }
  }

  printCoverageWarning(result, isMatrix);

  if (summary.total > 0) {
    const shown = worstFirst(result.clashes).slice(0, HUMAN_CLASH_CAP);
    process.stdout.write(`\n  Top ${shown.length} of ${summary.total} clashes:\n`);
    for (const clash of shown) {
      process.stdout.write(`${formatClashRow(clash)}\n`);
    }
    const dropped = summary.total - shown.length;
    if (dropped > 0) {
      process.stdout.write(`\n  ... ${dropped} more clash(es) not shown (use --json for the full list).\n`);
    }
  }
  process.stdout.write('\n');
}

/** Flags that take a value: the value is never the model path (`--a IfcWall m.ifc`). */
const CLASH_VALUE_FLAGS = new Set([
  '--a', '--b', '--bcf', '--bcf-status', '--clearance', '--csv',
  '--group', '--max-topics', '--mode', '--tolerance',
]);

export async function clashCommand(args: string[]): Promise<void> {
  // The geometry/opening pipeline (including wasm print bindings captured at
  // module init) writes "[IFC-LITE] ..." diagnostics via console.log/info,
  // which land on stdout and corrupt the --json payload (consumers were forced
  // to scrape the trailing JSON). Route ALL console diagnostics to stderr for
  // the whole run - before any wasm init - so stdout carries exactly one JSON
  // document (or the human summary) and nothing else.
  routeConsoleDiagnosticsToStderr();

  const [filePath] = positionals(args, CLASH_VALUE_FLAGS);
  if (!filePath) {
    fatal('Usage: ifc-lite clash <file.ifc> [--a <selector>] [--b <selector>] [--mode hard|clearance] [--tolerance N] [--clearance N] [--matrix] [--bcf <out.bcfzip>] [--group cluster|rule|typePair|element] [--bcf-status <status>] [--max-topics N] [--csv <out.csv>] [--json]');
  }

  const jsonOutput = hasFlag(args, '--json');
  const isMatrix = hasFlag(args, '--matrix');
  const mode = parseMode(getFlag(args, '--mode'));
  const tolerance = parseNumberFlag(getFlag(args, '--tolerance'), '--tolerance');
  const clearance = parseNumberFlag(getFlag(args, '--clearance'), '--clearance');
  const bcfPath = getFlag(args, '--bcf');
  const csvPath = getFlag(args, '--csv');
  guardOutputs([], { '--csv': csvPath, '--bcf': bcfPath });
  // `ifc-lite clash m.ifc --csv m.ifc` names the input as an output, and a
  // successful run would replace the IFC with CSV bytes. Refuse any output that
  // is the input file, by path or through a link.
  for (const [flag, out] of [['--csv', csvPath], ['--bcf', bcfPath]] as const) {
    if (out && localModelPath(filePath) && isSameFile(out, filePath)) {
      fatal(`${flag} ${out} is the input model; pass a different output path (did you forget <file.ifc>?)`);
    }
  }
  const bcfGroupBy = parseGroupBy(getFlag(args, '--group'));
  const bcfStatus = getFlag(args, '--bcf-status');
  const maxTopics = parseNumberFlag(getFlag(args, '--max-topics'), '--max-topics');

  let store: IfcDataStore;
  try {
    ({ store } = await createHeadlessContext(filePath, { throwOnInputError: true }));
    assertParsedEntities(store, 'check');
  } catch (error: unknown) {
    if (!(error instanceof IfcInputError)) throw error;
    const message = error.message.startsWith('NOT EVALUATED:') ? error.message : `NOT EVALUATED: ${error.message}`;
    if (jsonOutput) printJson({ error: message });
    else process.stdout.write(`${message}\n`);
    process.exitCode = 2;
    return;
  }

  // `getProcessor()` (called from `meshModel` below) lazily creates and caches
  // `sharedProcessor` at module scope, session-scoped for this one `clash`
  // invocation — a fresh CLI process per run, so it was never freed on any
  // path out of this function (#1959 P2). Wrap the whole run in try/finally
  // so the WASM handle is freed on success, on a thrown clash/BCF error, and
  // is a no-op (nothing to dispose) when meshing itself never ran.
  try {
    const modelId = basename(filePath);
    if (!jsonOutput) process.stderr.write(`  Meshing ${modelId} ...\n`);
    const { meshes, coordinateInfo } = await meshModel(store, modelId);

    const { elements, exclusions } = elementsFromStep({ store, meshes, modelId });

    const rules = buildRules(args, mode, tolerance, clearance);

    const engine = createClashEngine({ backend: 'ts' });
    const rawResult = await engine.run(elements, rules, {
      exclusions,
      tolerance,
      onProgress: (p) => {
        if (!jsonOutput) {
          process.stderr.write(`\r  Clashing: ${p.phase} ${p.rule} (${p.done}/${p.total})`);
        }
      },
    });
    const seenNotEval = new Set<string>();
    const notEvaluated: NotEvaluatedEntry[] = [];
    for (const entry of [...getModelNotEvaluated(store), ...(rawResult.notEvaluated ?? [])]) {
      const key = `${entry.expressId ?? 'null'}\0${entry.reason}`;
      if (!seenNotEval.has(key)) { seenNotEval.add(key); notEvaluated.push(entry); }
    }
    const result: ClashResult = notEvaluated.length > 0 ? { ...rawResult, notEvaluated } : rawResult;
    if (!jsonOutput) process.stderr.write('\n');
    if (notEvaluated.length > 0) process.exitCode = 2;

    if (bcfPath) {
      const groups = groupClashes(result, { by: bcfGroupBy });
      if (bcfGroupBy === 'cluster' && isClusterGroupingIneffective(result.clashes, groups)) {
        // Common on MEP models: distribution-run contact points sit metres apart,
        // outside any defensible clustering radius, so clustering consolidates
        // nothing (every clash landed in its own group). Say so and name the
        // other modes rather than silently reporting one group per clash.
        process.stderr.write(
          `  Note: cluster grouping did not consolidate any clashes (${groups.length} groups from ${result.clashes.length} clashes) — try --group rule, --group typePair, or --group element instead.\n`,
        );
      }
      const project = await createBCFFromClashResult(result, groups, {
        author: 'ifc-lite clash',
        projectName: 'Clash report',
        // Headless: no snapshots (no renderer) — viewer export embeds those.
        // Clash bounds are in the mesher's shifted frame; BCF cameras are
        // world coordinates, or other tools look kilometres away (#4879).
        worldOffset: renderFrameWorldOffset(coordinateInfo),
        ...(bcfStatus ? { status: bcfStatus } : {}),
        ...(maxTopics != null ? { maxTopics } : {}),
      });
      const blob = await writeBCF(project);
      const buffer = Buffer.from(await blob.arrayBuffer());
      await writeFile(bcfPath, buffer);
      process.stderr.write(`  BCF report written to ${bcfPath} (${groups.length} topic group(s), grouped by ${bcfGroupBy})\n`);
    }

    if (csvPath) {
      const rows = await writeClashCsv(csvPath, result, store, modelId);
      process.stderr.write(`  CSV table written to ${csvPath} (${rows} clash row(s))\n`);
    }

    if (jsonOutput) {
      const total = result.clashes.length;
      const clashes = worstFirst(result.clashes).slice(0, JSON_CLASH_CAP);
      const truncated = total > clashes.length
        ? { reason: `capped at ${JSON_CLASH_CAP} clashes for display`, dropped: total - clashes.length }
        : null;
      // `ruleCoverageOutcome` is the machine-readable form of the same signal
      // printed by `printCoverageWarning` in the human summary: 'no-match'
      // means no rule in `rulesRun` matched any elements — the matrix never
      // ran a real comparison, so `summary.total === 0` here does NOT mean
      // "model is clean". Never fails the command; consumers decide what to
      // do with it.
      printJson({
        summary: result.summary,
        truncated,
        ruleCoverageOutcome: classifyRuleCoverage(result),
        ruleCoverage: result.ruleCoverage?.map(({ matchedElements: _objects, ...coverage }) => coverage) ?? null,
        clashes,
        ...(notEvaluated.length > 0 ? { notEvaluated } : {}),
      });
      return;
    }

    printHumanSummary(result, isMatrix);
  } finally {
    // Reset BEFORE disposing, and never let a cleanup failure escape.
    //
    // Ordering: if `dispose()` throws, an assignment placed after it is
    // skipped, leaving `sharedProcessor` pointing at a processor whose handle
    // may be half-freed — the next `clashCommand` in the same host would then
    // reuse it. That is the dangling-reference case the reset exists to
    // prevent, reintroduced on the failure path. Clearing first cannot be
    // skipped. (#2128 review)
    //
    // Not hypothetical: #1922 is an OOM inside a drained job aborting the
    // WASM module at dispose time — precisely a throwing `dispose()`.
    //
    // Swallowed: a cleanup failure must not replace the clash/BCF error the
    // caller was about to see. Warned, not silent, per the no-silent-catch
    // rule.
    const processor = sharedProcessor;
    sharedProcessor = undefined;
    try {
      processor?.dispose();
    } catch (err) {
      console.warn('[clash] geometry processor dispose failed; continuing', err);
    }
  }
}
