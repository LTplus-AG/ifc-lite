/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite schedule <file.ifc> [--preset <name>] --type <IfcClass>
 *                    --columns "<Header>=<path>[, ...]"
 *                    [--where "<expr>"] [--sort "<Header>[:asc|desc][, ...]"]
 *                    [--group-by "<Header>[, ...]"]
 *                    [--subtotals "<agg>[, ...]"] [--format csv|json|md|html]
 *                    [--spec <file.json>] [--save <file.json>]
 *
 * `--preset door|window|space|wall|material-takeoff` supplies a default
 * `--type` and `--columns` (and, for some presets, a default group-by/sort/
 * subtotals) so a common schedule runs with no other flags. An explicit flag of
 * the same name overrides the preset's default; `--where`/`--format` apply as
 * normal. See `schedule-presets.ts`.
 *
 * `--spec <file.json>` loads a saved schedule definition (see
 * `schedule-spec.ts`) supplying the same defaults a preset would (lower
 * priority than an explicit flag, higher priority than `--preset`); `--save
 * <file.json>` writes the definition this invocation resolved to — after any
 * `--preset`/`--spec` defaults are folded in — so it can be re-run later with
 * `--spec` alone. A spec that names an unresolvable preset, isn't valid JSON,
 * or is missing both `type` and `preset` is a `fatal(...)`, never a silent
 * empty schedule.
 *
 * Produce a tabular schedule of one IFC class: pick the entities of `--type`,
 * (optionally) narrow them with the same `--where` filter `query` uses, and
 * emit one row per entity with the requested columns. A column path is a plain
 * attribute name, a `PsetName.PropName`, or a `QtoName.QtyName`, resolved
 * through the SAME resolver the `export` command uses so schedule columns and
 * query filters agree on type-inheritance / same-named-pset / complex-property
 * behaviour. `--format md` emits a GFM table; `--format html` emits a
 * standalone HTML document — both lay out `--group-by`/`--subtotals` rows
 * identically to CSV/JSON (see `schedule-render-md.ts`/`schedule-render-html.ts`)
 * and escape cell text for their format (`|`/newline for Markdown;
 * `&`/`<`/`>`/quotes for HTML — model text is untrusted).
 *
 * `--sort`, `--group-by` and `--subtotals` all name column HEADERS (never
 * paths); a header that is not among `--columns` is a `fatal(...)`. Rows are
 * ordered by group first (so each group is contiguous) then by the remaining
 * sort keys, with the original entity order as the stable tiebreaker.
 * `--subtotals` emits a subtotal row after each group and a grand-total row;
 * without `--group-by` it emits only the grand total.
 */

import { createReadContext } from '../type-inherited-values.js';
import { getFlag, fatal, printJson, firstNonBlank, isBlank, positionals } from '../output.js';
import { normalizeTypeName, parseWhereFilter, applyWhereFilter } from './query.js';
import { resolveColumnValue } from './export.js';
import { parseColumnSpec, type ScheduleColumn } from './schedule-columns.js';
import {
  renderScheduleCsv,
  renderScheduleJson,
  renderScheduleCsvWithSubtotals,
  renderScheduleJsonWithSubtotals,
  type ScheduleRow,
} from './schedule-render.js';
import { renderScheduleMarkdown, renderScheduleMarkdownWithSubtotals } from './schedule-render-md.js';
import { renderScheduleHtml, renderScheduleHtmlWithSubtotals } from './schedule-render-html.js';
import { parseSortSpec, parseGroupBySpec, orderRows } from './schedule-group.js';
import { parseSubtotalsSpec, buildSubtotalPlan } from './schedule-aggregate.js';
import { resolvePreset } from './schedule-presets.js';
import { loadScheduleSpec, saveScheduleSpec, type ScheduleSpec } from './schedule-spec.js';
import type { EntityRef } from '@ifc-lite/sdk';
import type { CliEntityLike, CliScheduleBim } from './cli-bim-types.js';

const FORMATS = ['csv', 'json', 'md', 'html'] as const;
type ScheduleFormat = (typeof FORMATS)[number];

/**
 * Resolve one column path against one entity.
 *
 * A `Set.Member` path (and the five native attributes) goes through the shared
 * `resolveColumnValue` the `export` command uses, so schedule columns inherit
 * its type-inheritance / same-named-pset / complex-property behaviour and agree
 * with `--where`. A plain attribute name the shared resolver does not treat as
 * native (e.g. `Tag`, `PredefinedType`) is then read from the canonical
 * entity-attribute list — the same surface `query --attributes` exposes — so a
 * missing value stays `null`.
 */
export function resolveScheduleValue(entity: CliEntityLike, path: string, bim: CliScheduleBim): unknown {
  // `Material` is a pseudo-column: resolve the element's associated material
  // name through the same fallback chain `packages/mcp/src/material-naming.ts`
  // `materialFallbackName` applies (duplicated locally the same way
  // `firstNonBlank`/`isBlank` already are in `output.ts` — a cross-package
  // import would widen `@ifc-lite/mcp`'s public surface for one helper). A
  // plain `.name`/`.materials[0]` pair (the pre-fix behaviour) only covers a
  // bare `IfcMaterial` or `IfcMaterialList`: the normal `IfcWall` shape is a
  // `MaterialLayerSet` with no top-level `LayerSetName`, whose real name
  // lives on `layers[]`/`profiles[]`/`constituents[]` — reading only
  // `.name`/`.materials[0]` returns `null` for every such wall, and
  // `--preset material-takeoff`'s default `--group-by Material` collapses
  // them into one unlabelled group instead of one group per real material.
  // A whitespace-only leaf name falls through the same way (#3714's family),
  // and a fully blank result renders `(no material)` — the same placeholder
  // `query --group-by material` uses — rather than a silent empty cell, so a
  // group-by/subtotal on `Material` buckets blank elements together under a
  // readable label instead of splitting on `null` vs `''` vs whitespace.
  if (path === 'Material') {
    const mat = bim.materials(entity.ref) as
      | {
          name?: string;
          materials?: Array<{ name?: string }>;
          layers?: Array<{ materialName?: string }>;
          profiles?: Array<{ materialName?: string }>;
          constituents?: Array<{ materialName?: string }>;
        }
      | null
      | undefined;
    if (!mat) return '(no material)';
    return (
      firstNonBlank(
        mat.name,
        mat.materials?.[0]?.name,
        mat.layers?.find(l => !isBlank(l.materialName))?.materialName,
        mat.profiles?.find(p => !isBlank(p.materialName))?.materialName,
        mat.constituents?.find(c => !isBlank(c.materialName))?.materialName,
      ) ?? '(no material)'
    );
  }

  // A dot-free path checks the canonical entity-attribute list FIRST.
  // resolveColumnValue's own bare-name fallback (below) sweeps EVERY property
  // and quantity set for a member with that literal name — a user-authored
  // pset property that happens to share a schema attribute's name (e.g. a
  // "Tag" property in some custom Pset) would otherwise shadow the real
  // IfcDoor.Tag attribute that a column like --preset door's `Mark=Tag`
  // means. A dotted `Pset.Prop`/`Qto.Qty` path is unambiguous and always
  // goes straight through resolveColumnValue.
  if (!path.includes('.')) {
    const attrs = bim.attributes(entity.ref) as Array<{ name: string; value: unknown }>;
    const hit = attrs.find(a => a.name === path);
    if (hit && hit.value != null) return hit.value;
  }

  const viaColumn = resolveColumnValue(entity, path, bim);
  if (viaColumn != null) return viaColumn;


  return null;
}

/** Wrap a single-argument function so a repeated call with the SAME argument (by `===`) is served from cache instead of re-invoked. */
function memoize<A, R>(fn: (arg: A) => R): (arg: A) => R {
  const cache = new Map<A, R>();
  return (arg: A) => {
    const hit = cache.get(arg);
    if (hit !== undefined || cache.has(arg)) return hit as R;
    const result = fn(arg);
    cache.set(arg, result);
    return result;
  };
}

/**
 * Wrap `bim` so `properties`/`quantities`/`attributes`/`materials` — the only
 * four methods `resolveScheduleValue` (and the `resolveColumnValue` it
 * delegates to) ever call — are read at most ONCE per entity ref for the
 * whole schedule, however many `--columns` request them. Resolving each
 * column independently means an N-column row calls e.g. `bim.properties(ref)`
 * N times for the identical entity, re-walking the same property-set list
 * from scratch each time.
 */
function memoizedColumnAccessors(bim: CliScheduleBim): CliScheduleBim {
  return {
    properties: memoize((ref: EntityRef) => bim.properties(ref)),
    quantities: memoize((ref: EntityRef) => bim.quantities(ref)),
    attributes: memoize((ref: EntityRef) => bim.attributes(ref)),
    materials: memoize((ref: EntityRef) => bim.materials(ref)),
  };
}

/**
 * Build one row per entity, resolving every declared column. Reads
 * properties/quantities/attributes/materials at most once per entity
 * (see `memoizedColumnAccessors`) — measured 5.6x on FM_ARC_DigitalHub,
 * 6 columns: 40.6ms -> 7.2ms per row build.
 */
export function buildScheduleRows(entities: readonly CliEntityLike[], columns: ScheduleColumn[], bim: CliScheduleBim): ScheduleRow[] {
  const cached = memoizedColumnAccessors(bim);
  return entities.map(e => columns.map(col => resolveScheduleValue(e, col.path, cached)));
}

/** Flags that take a value: the value is never the model path (`--type IfcWall m.ifc`). */
const SCHEDULE_VALUE_FLAGS = new Set([
  '--columns', '--format', '--group-by', '--preset', '--save', '--sort',
  '--spec', '--subtotals', '--type', '--where',
]);

export async function scheduleCommand(args: string[]): Promise<void> {
  const [filePath] = positionals(args, SCHEDULE_VALUE_FLAGS);
  if (!filePath) {
    fatal('Usage: ifc-lite schedule <file.ifc> --type IfcDoor --columns "Name=Name, Mark=Pset_DoorCommon.Reference" [--where PsetName.Prop=Value] [--format csv|json]');
  }

  // --spec loads a saved definition (see schedule-spec.ts); its fields sit
  // between an explicit flag (wins) and a --preset default (loses) in
  // precedence, whether the preset comes from --preset or the spec's own
  // "preset" field.
  const specPath = getFlag(args, '--spec');
  const spec: ScheduleSpec | undefined = specPath ? await loadScheduleSpec(specPath) : undefined;

  // --preset supplies default type/columns (and optionally group-by/sort/
  // subtotals); an explicit flag of the same name overrides the preset default.
  const presetName = getFlag(args, '--preset') ?? spec?.preset;
  const preset = presetName ? resolvePreset(presetName) : undefined;

  const typeRaw = getFlag(args, '--type') ?? spec?.type ?? preset?.type;
  if (!typeRaw) {
    fatal('--type is required (or pass --preset/--spec), e.g. --type IfcDoor or --preset door');
  }
  const type = normalizeTypeName(typeRaw);

  const columnsSpec = getFlag(args, '--columns') ?? spec?.columns ?? preset?.columns;
  const columns = parseColumnSpec(columnsSpec);

  const format = (getFlag(args, '--format') ?? spec?.format ?? 'csv').toLowerCase();
  if (!FORMATS.includes(format as ScheduleFormat)) {
    fatal(`Unknown --format "${format}". Expected ${FORMATS.join(', ')}.`);
  }

  const whereFilter = getFlag(args, '--where') ?? spec?.where;

  // --sort / --group-by / --subtotals name declared column HEADERS; an unknown
  // header is a fatal(...) with the valid headers listed (raised during parse).
  const sortSpec = getFlag(args, '--sort') ?? spec?.sort ?? preset?.sort;
  const groupBySpec = getFlag(args, '--group-by') ?? spec?.groupBy ?? preset?.groupBy;
  const subtotalsSpec = getFlag(args, '--subtotals') ?? spec?.subtotals ?? preset?.subtotals;
  const sortKeys = parseSortSpec(sortSpec, columns);
  const groupKeys = parseGroupBySpec(groupBySpec, columns);
  const subtotalAggs = parseSubtotalsSpec(subtotalsSpec, columns);

  // --save's target path is captured here (so --save itself is validated up
  // front, same as every other flag) but the file is written only once this
  // run has actually succeeded — see below.
  const savePath = getFlag(args, '--save');

  const { bim } = await createReadContext(filePath);

  let entities = bim.query().byType(...type.split(',')).toArray();

  // --where reuses the exact query filter (property sets + quantity fallback).
  if (whereFilter) {
    const parsed = parseWhereFilter(whereFilter);
    entities = applyWhereFilter(entities, parsed, bim);
  }

  // One row per entity, in entity order — the stable tiebreaker for ordering.
  let rows: ScheduleRow[] = buildScheduleRows(entities, columns, bim);

  // Order once, after row assembly: groups contiguous, then remaining sort keys.
  if (sortKeys.length > 0 || groupKeys.length > 0) {
    rows = orderRows(rows, sortKeys, groupKeys);
  }

  // --save persists the definition this invocation actually resolved to
  // (after --preset/--spec defaults are folded in), so the written file is
  // self-contained and reloadable with --spec alone. Written only here, once
  // --type/--where/--sort/--group-by/--subtotals have all parsed AND the
  // input file has loaded successfully — writing it any earlier (its
  // original position, before --where was even parsed and before the input
  // file was opened) could persist a broken spec despite the run's own
  // non-zero exit.
  if (savePath) {
    await saveScheduleSpec(savePath, {
      type, columns: columnsSpec, where: whereFilter,
      sort: sortSpec, groupBy: groupBySpec, subtotals: subtotalsSpec, format,
    });
  }

  if (subtotalAggs.length > 0) {
    const plan = buildSubtotalPlan(rows, groupKeys, subtotalAggs);
    if (format === 'json') {
      printJson(renderScheduleJsonWithSubtotals(columns, plan));
      return;
    }
    if (format === 'md') {
      process.stdout.write(renderScheduleMarkdownWithSubtotals(columns, plan) + '\n');
      return;
    }
    if (format === 'html') {
      process.stdout.write(renderScheduleHtmlWithSubtotals(columns, plan));
      return;
    }
    process.stdout.write(renderScheduleCsvWithSubtotals(columns, plan) + '\n');
    return;
  }

  if (format === 'json') {
    printJson(renderScheduleJson(columns, rows));
    return;
  }
  if (format === 'md') {
    process.stdout.write(renderScheduleMarkdown(columns, rows) + '\n');
    return;
  }
  if (format === 'html') {
    process.stdout.write(renderScheduleHtml(columns, rows));
    return;
  }

  process.stdout.write(renderScheduleCsv(columns, rows) + '\n');
}
