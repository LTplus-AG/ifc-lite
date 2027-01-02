/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Commands that write their result to a path given by `--out`.
 *
 * `--out` was listed under the global `Options:` block, and is not global: the
 * 21 commands not named here parse no such flag, so `info --json --out f.json`
 * wrote to stdout, created nothing and exited 0 (#5528). It is documented per
 * command instead -- each of these already shows `--out F` on its own line in
 * `Commands:` -- and passing it to any other command is refused rather than
 * swallowed.
 */
const COMMANDS_WITH_OUT = new Set([
  'export', 'diagnose-geometry', 'extract-entities', 'anonymize', 'bcf', 'create',
  'merge', 'convert', 'rekey', 'mutate', 'generate-spaces', 'derive-structural', 'analyze', 'lod',
  'simplify', 'delivery', 'flow', 'semantic', 'storey', 'georef', 'site-context', 'lca',
  'git-merge',
]);

/**
 * Commands where only some subcommands write to `--out` (#12143). `ext keygen
 * --out k` is documented and was refused as "ext has no --out"; listing all of
 * `ext` would instead let `ext verify b.iflx --out r.json` exit 0 having
 * written nothing, the silent case #5528 removed.
 */
export const SUBCOMMANDS_WITH_OUT: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['ext', new Set(['keygen', 'pack', 'sign'])],
  ['layer', new Set(['bake'])],
  ['param', new Set(['import-etim', 'batch'])],
]);

/** Whether `command` (with its own `args`, subcommand first) writes to `--out`. */
export function takesOut(command: string, args: readonly string[]): boolean {
  return COMMANDS_WITH_OUT.has(command) || (SUBCOMMANDS_WITH_OUT.get(command)?.has(args[0]) ?? false);
}

/** The commands and subcommands that take `--out`, for a refusal message. */
export function describeOutCommands(): string {
  const subcommands = [...SUBCOMMANDS_WITH_OUT]
    .flatMap(([command, subs]) => [...subs].map((sub) => `${command} ${sub}`));
  return [...COMMANDS_WITH_OUT, ...subcommands].sort().join(', ');
}

/**
 * Why an `--out` on this command line cannot be what the user meant, or `null`
 * when it can.
 *
 * Each handler reads `--out` with `getFlag`, which returns the very next token
 * whatever it is. So `export m.ifc --format csv --out --type IfcWall` wrote a
 * file literally named `--type` and dropped the filter, a trailing `--out`
 * wrote to stdout as though it had not been given, and a repeated `--out` kept
 * the first, all three exiting 0. Checked once here, before any handler runs.
 */
/**
 * Commands that validate their own `--out` so a refusal keeps their own
 * output contract (`storey --json` reports refusals as JSON on stdout).
 */
export const COMMANDS_CHECKING_OUT_THEMSELVES = new Set(['storey', 'param']);

export function checkOutFlag(args: string[]): string | null {
  const outIndexes = args.flatMap((arg, i) => (arg === '--out' ? [i] : []));
  if (outIndexes.length === 0) return null;
  if (outIndexes.length > 1) {
    return `--out was given ${outIndexes.length} times; a command writes one output file, so say which.`;
  }
  const value = args[outIndexes[0] + 1];
  if (value === undefined) return '--out needs a file path, but it is the last argument.';
  if (value.trim() === '') return '--out needs a file path, but it is empty.';
  if (value.startsWith('-')) return `--out needs a file path, but is followed by ${value}.`;
  return null;
}
