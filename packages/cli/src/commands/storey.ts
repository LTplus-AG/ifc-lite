/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite storey` (#9025): list, add, rename, re-level and delete storeys in
 * an IFC file through `bim.store`, the same path as the viewer's storey
 * manager and the MCP `storey_*` tools. Geometry follows storeys: contents
 * move with their storey, walls attached to the storey above resize and
 * stairs refit; every refusal is reported before anything is written.
 */

import { localModelPath } from '../model-input.js';
import { guardOutputs } from '../same-file.js';
import { storeyElementId, storeyTopConstraint } from './storey-constraint.js';
import { writeFile } from 'node:fs/promises';
import { StepExporter } from '@ifc-lite/export';
import type { StoreyDeleteMode, StoreyLevelEdit, StoreySummary } from '@ifc-lite/create';
import { createHeadlessContext } from '../loader.js';
import { fatal, hasFlag, printJson, writeWarnings } from '../output.js';
import { checkOutFlag } from '../out-flag-commands.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

export const STOREY_USAGE = `Usage: ifc-lite storey <file.ifc> <action> [options]

Actions:
  list                                       Storeys, highest first: id, name, elevation, floor-to-floor, elements
  add --name N --elevation M [--building ID] --out F
                                             Add a storey (copies the neighbouring storeys' placement);
                                             --building picks the building in a model with several
  add --from <storey> [--below] --out F      Add above (or below) a storey with its neighbours' naming and spacing
  constrain --element ID --top fixed|storeyAbove|storey|slab|roof [--target ID] --out F
                                             Fit an element top; --target names an explicit storey, slab or roof
  copy --ids ID,... --to <storey> [--to <storey> ...] --out F
                                             Copy selected products and their hosted children to target floors
  rename --storey <storey> --name N --out F  Rename a storey
  edit --storey <storey> --elevation M --out F
                                             Move that storey only; its contents move with it
  edit --storey <storey> --floor-height M --out F
                                             Set its floor-to-floor height; every storey above shifts
  delete --storey <storey> --out F [--move-to <storey> | --delete-contents]
                                             Delete a storey; one holding elements needs --move-to or --delete-contents

<storey> is a storey name, or #<express id> (a bare number is the id unless a storey has that name). Lengths are metres.

Options:
  --dry-run   Plan an add, edit or delete, or preview a constrain/copy, and report it (refusals, moves, resized walls, refit stairs); write nothing
  --json      Machine-readable output`;

/**
 * With `--json`, a failure is still one JSON document on stdout (what a
 * machine reads), naming the problem, before the usual exit; every storey
 * failure that does not already print its own goes through here.
 */
let jsonFailure: ((message: string) => void) | null = null;
function refuse(message: string): never {
  jsonFailure?.(message);
  return fatal(message);
}

function resolveStorey(rows: readonly StoreySummary[], value: string | undefined, flag: string): number {
  if (!value) refuse(`${flag} <storey> is required`);
  const available = () => rows.map((row) => `${row.Name} (#${row.expressId})`).join(', ') || '(none)';
  // `#36` is always the express id.
  if (/^#\d+$/.test(value!)) {
    const byId = rows.find((row) => row.expressId === Number(value!.slice(1)));
    return byId ? byId.expressId : refuse(`No storey has express id ${value}. Available: ${available()}`);
  }
  // The exact name first; letter case is only a fallback, so "Level 1" still names
  // one storey in a file that also has "level 1".
  const exact = rows.filter((row) => row.Name === value);
  const named = exact.length > 0 ? exact : rows.filter((row) => row.Name.toLowerCase() === value!.toLowerCase());
  const id = Number(value);
  const byId = /^\d+$/.test(value!) ? rows.find((row) => row.expressId === id) : undefined;
  // A bare number that is both one storey's id and another's name says neither: refuse it.
  if (byId && named.some((row) => row.expressId !== byId.expressId)) {
    return refuse(`"${value}" is #${byId.expressId}'s express id and also a storey name: write #${byId.expressId} for the id, or use the other storey's id`);
  }
  if (byId) return byId.expressId;
  if (named.length === 1) return named[0].expressId;
  return refuse(named.length > 1 ? `More than one storey is named "${value}": use #<express id>` : `Storey "${value}" not found. Available: ${available()}`);
}

/**
 * A value flag's operand. Absent is undefined; present without an operand (the
 * last argument, or followed by another `--flag`) is refused, never read as
 * absent: `--elevation` typed with no number must not fall back to a default.
 */
function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  // Given twice, one copy would be silently ignored (perhaps one with no value).
  if (args.indexOf(flag, index + 1) !== -1) return refuse(`${flag} is given more than once`);
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) return refuse(`${flag} needs a value`);
  return value;
}

function metres(value: string | undefined, flag: string): number {
  // `Number('')` is 0: a blank value must not read as ground level.
  const parsed = Number(value?.replace(',', '.'));
  if (value === undefined || value.trim() === '' || !Number.isFinite(parsed)) refuse(`${flag} must be a number of metres`);
  return parsed;
}

export async function storeyCommand(args: string[]): Promise<void> {
  const [filePath, action] = args.filter((a, index) => !a.startsWith('-') && !isFlagValue(args, index));
  if (!filePath || !action) refuse(STOREY_USAGE);
  const json = hasFlag(args, '--json');
  // Set on every run (a test or a long-lived caller may run several).
  jsonFailure = json ? (message) => printJson({ action, refusals: [{ message }] }) : null;
  const dryRun = hasFlag(args, '--dry-run');
  const outProblem = checkOutFlag(args);
  if (outProblem) refuse(outProblem);
  const out = flagValue(args, '--out');
  if (action === 'list' || !dryRun) guardOutputs([localModelPath(filePath)], { '--out': out }, refuse);
  const { bim, store, backend } = await createHeadlessContext(filePath!);
  // The CLI's headless backend holds one model under its fixed id.
  const modelId = 'default';
  const s = bim.store;
  const rows = () => s.listStoreyLevels(modelId);

  if (action === 'list') {
    const list = rows();
    // The listing is the command's data: stdout, so it pipes, or the --out file
    // instead of stdout, as every other command treats --out. Diagnostics stay on stderr.
    const text = json
      ? `${JSON.stringify(list, null, 2)}\n`
      : list.map((row) => {
        const height = row.height === null ? '—' : `${row.height.toFixed(3)} m`;
        return `#${row.expressId}\t${row.Name}\t${row.elevation.toFixed(3)} m\tfloor-to-floor ${height}\t${row.elementCount} elements\n`;
      }).join('');
    if (out) { await writeFile(out, text); process.stderr.write(`Written to ${out}\n`); }
    else if (json) printJson(list);
    else process.stdout.write(text);
    return;
  }

  const save = async (summary: Record<string, unknown>) => {
    if (!out) refuse('--out <file.ifc> is required (or use --dry-run)');
    const schema = (store.schemaVersion ?? 'IFC4') as Schema;
    const exported = new StepExporter(store, backend.getMutationView() ?? undefined).export({ schema, applyMutations: true, onWarnings: () => {} });
    const { warnings } = exported.stats;
    await writeFile(out!, exported.content);
    if (json) printJson({ ...summary, output: out, storeys: rows() });
    else process.stderr.write(`Written to ${out}\n`);
    // On stderr in both modes, so --json stdout keeps its shape.
    writeWarnings(warnings);
  };
  // A refused write reports as edit and delete do: with --json, a JSON document naming the refusal.
  const run = <T>(write: () => T, summary: Record<string, unknown> = {}): T => {
    try { return write(); } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (json) printJson({ action, ...summary, refusals: [{ message }] });
      return fatal(`Refused: ${message}`);
    }
  };

  switch (action) {
    case 'add': {
      const from = flagValue(args, '--from');
      let Name = flagValue(args, '--name');
      let Elevation = flagValue(args, '--elevation') === undefined ? undefined : metres(flagValue(args, '--elevation'), '--elevation');
      let referenceStoreyId: number | undefined;
      if (from !== undefined) {
        referenceStoreyId = resolveStorey(rows(), from, '--from');
        const side = hasFlag(args, '--below') ? 'below' : 'above';
        const suggestion = s.suggestStorey(modelId, referenceStoreyId, side);
        Name ??= suggestion.Name;
        Elevation ??= suggestion.Elevation;
      }
      if (!Name || Elevation === undefined) refuse('add needs --name and --elevation, or --from <storey>');
      // A model with several buildings needs to be told which one (or a --from storey, whose building it joins).
      const building = flagValue(args, '--building');
      const buildingId = building === undefined ? undefined : Number(building.replace(/^#/, ''));
      if (buildingId !== undefined && !Number.isInteger(buildingId)) refuse('--building must be the express id of an IfcBuilding');
      const params = { Name: Name!, Elevation: Elevation!, referenceStoreyId, buildingId };
      if (dryRun) {
        const plan = s.planAddStorey(modelId, params);
        report({ action, Name, Elevation, ...plan, ...(plan.refusal ? { refusals: [{ message: plan.refusal }] } : {}) }, json);
        if (plan.refusal) return fatal(`Refused: ${plan.refusal}`);
        return;
      }
      const ref = run(() => s.addStorey(modelId, params), { Name, Elevation });
      if (!json) process.stderr.write(`Added ${Name} at ${Elevation!.toFixed(3)} m as #${ref.expressId}\n`);
      await save({ action, added: ref.expressId });
      return;
    }
    case 'constrain': {
      if (!dryRun && !out) refuse('--out <file.ifc> is required (or use --dry-run)');
      const rawId = flagValue(args, '--element'), top = flagValue(args, '--top'), target = flagValue(args, '--target');
      const id = run(() => storeyElementId(rawId, '--element'));
      const constraint = run(() => storeyTopConstraint(top, target, value => resolveStorey(rows(), value, '--target')));
      const changed = run(() => s.setTopConstraint({ modelId, expressId: id }, constraint));
      const summary = { action, element: id, constraint, changed };
      if (dryRun) { report(summary, json); return; }
      await save(summary);
      return;
    }
    case 'copy': {
      if (!dryRun && !out) refuse('--out <file.ifc> is required (or use --dry-run)');
      const rawIds = flagValue(args, '--ids');
      const targets = repeatedFlagValues(args, '--to');
      if (targets.length === 0) refuse('copy needs --to <storey> (repeat for multiple target floors)');
      const ids = run(() => (rawIds ?? '').split(',').map(value => storeyElementId(value.trim(), '--ids')));
      const targetIds = targets.map(value => resolveStorey(rows(), value, '--to'));
      const copies = run(() => s.copyToStoreys(modelId, ids, targetIds));
      const summary = { action, copies };
      if (!json) for (const group of copies) for (const ref of group.refs) for (const notice of ref.unattachedTops ?? []) {
        process.stderr.write(`Note: #${notice.expressId} ${notice.reason}\n`);
      }
      if (dryRun) { report(summary, json); return; }
      await save(summary);
      return;
    }
    case 'rename': {
      const storeyId = resolveStorey(rows(), flagValue(args, '--storey'), '--storey');
      const Name = flagValue(args, '--name') ?? refuse('rename needs --name');
      run(() => s.renameStorey({ modelId, expressId: storeyId }, Name), { storey: storeyId, Name });
      if (dryRun) { report({ action, storey: storeyId, Name }, json); return; }
      await save({ action, storey: storeyId, Name });
      return;
    }
    case 'edit': {
      const storeyId = resolveStorey(rows(), flagValue(args, '--storey'), '--storey');
      const elevation = flagValue(args, '--elevation');
      const height = flagValue(args, '--floor-height');
      if ((elevation === undefined) === (height === undefined)) refuse('edit needs exactly one of --elevation or --floor-height');
      const edit: StoreyLevelEdit = elevation !== undefined
        ? { kind: 'elevation', storeyId, Elevation: metres(elevation, '--elevation') }
        : { kind: 'floorHeight', storeyId, Height: metres(height, '--floor-height') };
      const plan = s.planStoreyEdit(modelId, edit);
      const summary = {
        action, refusals: plan.refusals, notices: plan.notices,
        moves: plan.storeys.map(({ expressId, Name, from, to }) => ({ expressId, Name, from, to })),
        movedElements: plan.movedElementCount, resizedWalls: plan.walls.length, refitStairs: plan.stairs.length,
      };
      if (plan.refusals.length) {
        if (json) printJson(summary);
        return fatal(`Refused: ${plan.refusals.map((r) => r.message).join('; ')}`);
      }
      if (!json) {
        process.stderr.write(`Moves ${plan.storeys.length} storey(s) and ${plan.movedElementCount} element(s); resizes ${plan.walls.length} wall(s); refits ${plan.stairs.length} stair(s)\n`);
        for (const notice of plan.notices) process.stderr.write(`Note: ${notice.message} (${notice.elementIds.map((id) => `#${id}`).join(', ')})\n`);
      }
      if (dryRun) { if (json) printJson(summary); return; }
      run(() => s.editStorey(modelId, edit));
      await save(summary);
      return;
    }
    case 'delete': {
      const list = rows();
      const storeyId = resolveStorey(list, flagValue(args, '--storey'), '--storey');
      const moveTo = flagValue(args, '--move-to');
      if (moveTo !== undefined && hasFlag(args, '--delete-contents')) refuse('delete takes --move-to or --delete-contents, not both');
      const mode: StoreyDeleteMode = moveTo !== undefined
        ? { kind: 'move', targetStoreyId: resolveStorey(list, moveTo, '--move-to') }
        : hasFlag(args, '--delete-contents') ? { kind: 'deleteContents' } : { kind: 'empty' };
      const plan = s.planStoreyDelete({ modelId, expressId: storeyId }, mode);
      // What the plan does, so a dry run shows it: where a move goes and which elements it re-parents
      // (the storey's direct children), or everything a delete-with-contents removes.
      const summary = {
        action, storey: storeyId, mode: mode.kind, elements: plan.elementCount, refusals: plan.refusals,
        ...(mode.kind === 'move' ? { moveTo: mode.targetStoreyId, moves: plan.roots } : {}),
        ...(mode.kind === 'deleteContents' ? { deletes: plan.contents } : {}),
      };
      if (plan.refusals.length) {
        if (json) printJson(summary);
        return fatal(`Refused: ${plan.refusals.map((r) => r.message).join('; ')}`);
      }
      if (dryRun) { report(summary, json); return; }
      run(() => s.deleteStorey({ modelId, expressId: storeyId }, mode));
      await save(summary);
      return;
    }
    default:
      refuse(`Unknown storey action "${action}".\n\n${STOREY_USAGE}`);
  }
}

/** Positional values that belong to a value-taking flag are not the file or the action. */
function isFlagValue(args: readonly string[], index: number): boolean {
  const previous = index > 0 ? args[index - 1] : '';
  return ['--out', '--name', '--elevation', '--from', '--storey', '--floor-height', '--move-to', '--ids', '--to', '--element', '--top', '--target'].includes(previous);
}

function report(summary: Record<string, unknown>, json: boolean): void {
  if (json) printJson({ ...summary, dryRun: true });
  else process.stderr.write(`Dry run: ${JSON.stringify(summary)}\n`);
}

/** Repeated targets remain separate so storey names may contain commas. */
function repeatedFlagValues(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, i) => {
    if (arg !== flag) return [];
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) return refuse(`${flag} needs a value`);
    return [value];
  });
}
