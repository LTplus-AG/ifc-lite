/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite git-merge` — Git custom three-way merge driver for `.ifc` files.
 *
 * Git calling convention (`driver = ifc-lite git-merge %O %A %B %L %P`):
 *   - Writes the merged STEP file in place to `%A` (or to `--out <file>`).
 *   - Exits `0` on clean merge.
 *   - Exits `1` on merge conflict(s) (reports every conflict clearly on stderr;
 *     keeps `%A` as a valid parseable IFC file with non-conflicting changes
 *     applied and conflicting components kept at `ours`).
 *   - Exits `2` on fatal input/schema/unit/limit/usage errors WITHOUT touching `%A`.
 */

import { writeFile } from 'node:fs/promises';
import { getFlag, hasFlag, positionals, printJson, splitInlineValues } from '../output.js';
import { guardOutputs } from '../same-file.js';
import {
  GitIfcError,
  GitIfcInputError,
  resolveMaxBytes,
  resolveMaxEntities,
  sanitizeTerminalText,
} from '../git/errors.js';
import {
  formatGitMergeConflicts,
  runGitMerge,
  type GitMergeInput,
} from '../git/git-merge-engine.js';
import type { MergeResolveStrategy } from '../git/step-merge-apply.js';

const USAGE =
  'Usage:\n' +
  '  ifc-lite git-merge <base.ifc> <ours.ifc> <theirs.ifc> [marker-size] [path]\n' +
  '                     [--out <merged.ifc>] [--resolve ours|theirs]\n' +
  '                     [--conflicts-out <conflicts.json>] [--no-geometry]\n' +
  '                     [--max-bytes <N>] [--json]';

const VALUE_FLAGS = new Set([
  '--out',
  '--resolve',
  '--conflicts-out',
  '--max-bytes',
  '--max-entities',
]);

export interface ParsedGitMergeArgs {
  readonly input: GitMergeInput;
  readonly outputPath: string;
  readonly inPlace: boolean;
  readonly conflictsOut?: string;
  readonly json: boolean;
}

/** Parse CLI argv for `ifc-lite git-merge`. */
export function parseGitMergeArgs(rawArgs: readonly string[]): ParsedGitMergeArgs {
  // Git's own call, `%O %A %B %L %P`, holds no options. A tracked file may be
  // named like one (`--out=x.ifc`), so its path is never read as a flag.
  const fromGit = rawArgs.length === 5 && /^\d+$/.test(rawArgs[3]);
  const args = fromGit ? [] : splitInlineValues(rawArgs, [
    '--out',
    '--resolve',
    '--conflicts-out',
    '--max-bytes',
    '--max-entities',
  ]);
  const pos = fromGit ? [...rawArgs] : positionals(args, VALUE_FLAGS);
  if (pos.length < 3 || pos.length > 5) {
    throw new GitIfcInputError(
      'usage',
      `Expected 3 to 5 positional arguments (<base> <ours> <theirs> [marker-size] [path]), got ${pos.length}.\n${USAGE}`,
    );
  }

  const [basePath, oursPath, theirsPath, fourthArg, fifthArg] = pos;
  let pathArg: string | undefined = fifthArg;
  if (pos.length === 5 && !/^\d+$/.test(fourthArg)) {
    throw new GitIfcInputError(
      'usage',
      `Invalid conflict marker size "${fourthArg}" (expected positive integer %L from Git).\n${USAGE}`,
    );
  }
  if (pos.length === 4 && !/^\d+$/.test(fourthArg)) {
    pathArg = fourthArg;
  }

  let resolve: MergeResolveStrategy | undefined;
  if (hasFlag(args, '--resolve')) {
    const rawResolve = getFlag(args, '--resolve');
    if (rawResolve !== 'ours' && rawResolve !== 'theirs') {
      throw new GitIfcInputError('usage', '--resolve must be either "ours" or "theirs".');
    }
    resolve = rawResolve;
  }

  let conflictsOut: string | undefined;
  if (hasFlag(args, '--conflicts-out')) {
    const raw = getFlag(args, '--conflicts-out');
    if (!raw || raw.startsWith('-')) {
      throw new GitIfcInputError('usage', '--conflicts-out requires a file path.');
    }
    conflictsOut = raw;
  }

  const outFlag = getFlag(args, '--out');
  const inPlace = outFlag === undefined;
  const outputPath = outFlag ?? oursPath;

  if (!inPlace) {
    guardOutputs(
      [basePath, oursPath, theirsPath],
      { '--out': outFlag, '--conflicts-out': conflictsOut },
      (message) => {
        throw new GitIfcInputError('usage', message);
      },
    );
  } else if (conflictsOut) {
    guardOutputs(
      [basePath, oursPath, theirsPath],
      { '--conflicts-out': conflictsOut },
      (message) => {
        throw new GitIfcInputError('usage', message);
      },
    );
  }

  const maxBytes = resolveMaxBytes(getFlag(args, '--max-bytes'));
  const maxEntities = resolveMaxEntities(getFlag(args, '--max-entities'));

  return {
    input: {
      basePath,
      oursPath,
      theirsPath,
      displayPath: pathArg ?? outFlag ?? oursPath,
      resolve,
      geometry: !hasFlag(args, '--no-geometry'),
      maxBytes,
      maxEntities,
    },
    outputPath,
    inPlace,
    conflictsOut,
    json: hasFlag(args, '--json'),
  };
}

export async function gitMergeCommand(args: string[]): Promise<void> {
  try {
    const parsed = parseGitMergeArgs(args);
    const result = await runGitMerge(parsed.input);

    // Only write output once the merged STEP text is completely constructed AND verified in memory.
    if (!result.verificationFailed) {
      await writeFile(parsed.outputPath, result.mergedStep, result.encoding);
    }

    if (parsed.conflictsOut) {
      await writeFile(
        parsed.conflictsOut,
        JSON.stringify(
          {
            path: result.path,
            status: result.status,
            verificationFailed: Boolean(result.verificationFailed),
            stats: result.stats,
            conflicts: result.conflicts,
            contentAlignments: result.contentAlignments,
            warnings: result.warnings,
          },
          null,
          2,
        ) + '\n',
        'utf-8',
      );
    }

    if (parsed.json) {
      printJson({
        path: result.path,
        ...(result.verificationFailed ? {} : { outputPath: parsed.outputPath }),
        status: result.status,
        exitCode: result.exitCode,
        verificationFailed: Boolean(result.verificationFailed),
        entityCount: result.entityCount,
        stats: result.stats,
        conflicts: result.conflicts,
        contentAlignments: result.contentAlignments,
        warnings: result.warnings,
      });
    } else if (result.conflicts.length > 0) {
      process.stderr.write(formatGitMergeConflicts(result));
    } else {
      for (const warning of result.warnings) {
        process.stderr.write(`Warning: ${sanitizeTerminalText(warning)}\n`);
      }
      if (!parsed.inPlace) {
        process.stderr.write(
          `Merged ${sanitizeTerminalText(result.path)} -> ${sanitizeTerminalText(parsed.outputPath)} (${result.entityCount} entities, ${result.stats.autoMerged} auto-merged)\n`,
        );
      }
    }

    if (result.exitCode !== 0) {
      process.exit(result.exitCode);
    }
  } catch (error) {
    if (error instanceof GitIfcError) {
      process.stderr.write(`Error [git-merge/${error.code}]: ${error.message}\n`);
      process.exit(error.exitCode);
    }
    throw error;
  }
}
