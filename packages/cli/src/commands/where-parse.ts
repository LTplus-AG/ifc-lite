/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared `--where` argument validation, inline-flag normalization, and filter
 * syntax parser. Kept free of external package imports so lightweight CLI
 * entry points (`index.ts`, `export-command.ts`) can use it without pulling in
 * `@ifc-lite/query` or `@ifc-lite/sdk`.
 */

import { fatal, splitInlineValues } from '../output.js';
import { QUERY_VALUE_FLAGS } from './query-flags.js';

export interface ParsedWhereFilter {
  psetName: string;
  propName: string;
  operator: string;
  value?: string;
}

/** Flags of `mutate` that take a value: the value is never the model path. */
export const MUTATE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--id', '--out', '--set', '--rename', '--type', '--where',
]);

/** Flags of `export` that take a value; their values are never the input path. */
export const EXPORT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--format', '--out', '--type', '--columns', '--separator', '--limit', '--where',
  '--units', '--coordinates', '--layers', '--properties', '--3dm-version',
  '--storey', '--name', '--schema', '--scale', '--kernel', '--retained-engine', '--retained-report', '--up-axis',
  '--latitude', '--longitude', '--elevation', '--date', '--sky', '--north', '--ground-reflectance',
  '--turbidity', '--horizontal-illuminance', '--workplane-height', '--grid-spacing', '--wall-offset', '--glazing-transmittance',
]);

/** Flags of `schedule` that take a value: the value is never the model path. */
export const SCHEDULE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--columns', '--format', '--group-by', '--preset', '--save', '--sort',
  '--spec', '--subtotals', '--type', '--where',
]);

/** Flags of `analyze` that take a value: the value is never the input path. */
export const ANALYZE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--viewer', '--rules', '--out', '--name', '--type', '--missing', '--where',
  '--heatmap', '--palette', '--color',
]);

/** Value-flag tables for commands that accept `--where`. */
export const WHERE_COMMAND_VALUE_FLAGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['query', QUERY_VALUE_FLAGS],
  ['export', EXPORT_VALUE_FLAGS],
  ['mutate', MUTATE_VALUE_FLAGS],
  ['schedule', SCHEDULE_VALUE_FLAGS],
  ['analyze', ANALYZE_VALUE_FLAGS],
]);

function valueFlagsForCommand(command: string, args: readonly string[]): ReadonlySet<string> | undefined {
  if (command === 'schedule' && args[0] === 'tasks') return undefined;
  return WHERE_COMMAND_VALUE_FLAGS.get(command);
}

/**
 * Split `--flag=value` tokens for all declared value flags of a `--where`
 * command so inline syntax like `--where=P.Zone=A` is parsed identically to
 * `--where P.Zone=A`.
 */
export function normalizeWhereCommandArgs(command: string, args: readonly string[]): string[] {
  const valueFlags = valueFlagsForCommand(command, args);
  if (!valueFlags) return [...args];
  return splitInlineValues(args, [...valueFlags]);
}

/**
 * Read and validate `--where` from already-normalized argv, failing closed on
 * missing, blank, flag-looking, or duplicate `--where` occurrences so a broken
 * filter can never silently fall through to an unfiltered operation.
 */
export function resolveWhereFlag(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
): string | undefined {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '--where') {
      if (i + 1 >= args.length) {
        fatal('--where requires a filter expression (e.g. PsetName.PropName=Value), but it is the last argument.');
      }
      const value = args[i + 1];
      if (value.trim() === '') {
        fatal('--where requires a non-empty filter expression (e.g. PsetName.PropName=Value).');
      }
      if (value.startsWith('-')) {
        fatal(`--where requires a filter expression, but is followed by "${value}".`);
      }
      values.push(value);
      i++;
      continue;
    }
    if (valueFlags.has(arg)) {
      i++;
    }
  }
  if (values.length > 1) {
    fatal(`--where was given ${values.length} times; only one --where filter is supported.`);
  }
  return values[0];
}

/** Validate `--where` before command dispatch unless help was requested. */
export function validateWhereBeforeDispatch(
  command: string,
  args: readonly string[],
  wantsHelp: boolean,
): void {
  if (wantsHelp) return;
  const valueFlags = valueFlagsForCommand(command, args);
  if (!valueFlags) return;
  resolveWhereFlag(args, valueFlags);
}

/**
 * Operators ordered with two-character tokens before single-character tokens so
 * a tie at the same index selects the longer operator (`!=` over `=`, `~=` over
 * `~`, `>=`/`<=` over `>`/`<`), while scanning left-to-right ensures the leftmost
 * operator wins over any operator characters appearing inside the RHS value.
 */
const WHERE_OPERATORS = ['!=', '>=', '<=', '~=', '>', '<', '=', '~'] as const;

/**
 * Parse a `--where` filter string into `psetName`, `propName`, `operator`, and
 * optional `value`.
 */
export function parseWhereFilter(filter: string): ParsedWhereFilter {
  const dotIdx = filter.indexOf('.');
  if (dotIdx <= 0) {
    fatal(`Invalid --where syntax: "${filter}". Expected: PsetName.PropName[=Value]`);
  }

  const psetName = filter.slice(0, dotIdx);
  const rest = filter.slice(dotIdx + 1);

  for (let i = 1; i < rest.length; i++) {
    for (const op of WHERE_OPERATORS) {
      if (rest.startsWith(op, i)) {
        const propName = rest.slice(0, i);
        const value = rest.slice(i + op.length);
        const mappedOp = op === '~' ? 'contains' : op === '~=' ? 'matches' : op;
        return { psetName, propName, operator: mappedOp, value };
      }
    }
  }

  return { psetName, propName: rest, operator: 'exists' };
}
