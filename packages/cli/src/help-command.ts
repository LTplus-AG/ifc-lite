/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-command `--help` extraction and command-specific supplementary sections.
 * Split out of `help.ts` to keep the global command table below the module-size limit.
 */

const COMMAND_EXTRA_HELP: Readonly<Record<string, readonly string[]>> = {
  export: [
    '',
    '  CityJSON (--format cityjson|cityjsonseq):',
    '    --scale STEP                 Vertex grid in output units (default 0.001)',
    '    --blocks-only                Buildings as LoD0/LoD1 only; no room/element geometry',
    '',
    '  GeoParquet (--format geoparquet, requires --out):',
    '    One row per entity, plan footprint as WKB; EPSG CRS when IfcMapConversion resolves',
    '',
    '  Experimental:',
    '    --kernel exact|retained       Geometry kernel (default: exact)',
    '    --retained-engine DIR        Staged engine; or IFCLITE_RETAINED_ENGINE (engine minimum 20.6, CLI requires Node >=22)',
    '    --retained-report FILE       Deterministic JSON coverage and refusals',
    '    Retained requires --format obj; fully presented products are final.',
    '    Otherwise shape-only, marked PresentationObligationsUnmet.',
    '    No exact fallback. Zero published products fails without writing files.',
  ],
};

/**
 * The `Commands:` block, as a map from command name to its rows (the command's
 * own line plus any deeper-indented continuation lines).
 *
 * Derived from the same literal `buildHelp` returns rather than a second
 * hand-written table: `scripts/docs/generate-docs-sections.mjs` already parses
 * that block for the docs table, so a per-command help built any other way
 * would be a third place to forget when a flag changes.
 *
 * A command row starts at exactly four spaces then the name; continuation rows
 * are indented deeper. Long names (`diagnose-geometry`, `extract-entities`)
 * leave only ONE space before their `<args>`, so the gap is `\s+`, not `\s{2,}`.
 */
function parseCommandBlock(help: string): Map<string, string[]> {
  const block = help.match(/\n {2}Commands:\n([\s\S]*?)\n {2}Options:/);
  const commands = new Map<string, string[]>();
  if (!block) return commands;

  let current: string[] | undefined;
  for (const line of block[1].split('\n')) {
    const head = line.match(/^ {4}([a-z][\w-]*)\s+\S/);
    if (head) {
      current = [line];
      commands.set(head[1], current);
    } else if (current && /^ {6,}\S/.test(line)) {
      current.push(line);
    } else if (line.trim() === '') {
      current = undefined;
    }
  }
  return commands;
}

/**
 * Format help for ONE command from the global help text.
 *
 * Returns `null` for a name the help text does not document, so the caller can
 * fall back to the global help rather than print an empty section.
 */
export function formatCommandHelp(globalHelp: string, command: string): string | null {
  const rows = parseCommandBlock(globalHelp).get(command);
  if (!rows) return null;
  const extra = Object.hasOwn(COMMAND_EXTRA_HELP, command) ? COMMAND_EXTRA_HELP[command] : [];
  return [
    ``,
    `  ifc-lite ${command} — see \`ifc-lite --help\` for every command`,
    ``,
    ...rows,
    ...extra,
    ``,
    `  Full reference: https://ifclite.dev/docs/guide/cli/`,
    ``,
  ].join('\n');
}
