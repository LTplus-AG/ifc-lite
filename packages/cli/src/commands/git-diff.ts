/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite git-diff` — Git external diff driver for `.ifc` files.
 *
 * Accepts either Git's 7- or 9-argument external diff calling convention:
 *   `ifc-lite git-diff <path> <old-file> <old-hex> <old-mode> <new-file> <new-hex> <new-mode> [rename-to meta]`
 * or a direct two-file comparison:
 *   `ifc-lite git-diff <old.ifc> <new.ifc>`
 *
 * Exits 0 on success (required by Git `diff.<driver>.command`), or 2 on bad
 * input / size limit / usage errors.
 */

import { getFlag, hasFlag, positionals, printJson, routeConsoleDiagnosticsToStderr, splitInlineValues } from '../output.js';
import {
  GitIfcError,
  GitIfcInputError,
  isGitNullPath,
  resolveMaxBytes,
  resolveMaxEntities,
  sanitizeTerminalText,
} from '../git/errors.js';
import { formatGitDiffReport, runGitDiff, type GitDiffInput } from '../git/git-diff-engine.js';

const USAGE =
  'Usage:\n' +
  '  ifc-lite git-diff <old.ifc> <new.ifc> [--json] [--no-geometry] [--color|--no-color] [--max-bytes N]\n' +
  '  ifc-lite git-diff <path> <old-file> <old-hex> <old-mode> <new-file> <new-hex> <new-mode>  (Git external diff driver)';

const VALUE_FLAGS = new Set(['--max-bytes', '--max-entities']);
const HEX_OR_DOT_RE = /^(?:\.|[0-9a-fA-F]{7,64})$/;
const MODE_OR_DOT_RE = /^(?:\.|[0-7]{6})$/;

export interface ParsedGitDiffArgs {
  readonly input: GitDiffInput;
  readonly json: boolean;
  readonly color: boolean;
}

/** Parse CLI argv for `ifc-lite git-diff`, supporting 1-arg unmerged, 2-arg, and Git 7/9-arg invocations. */
export function parseGitDiffArgs(rawArgs: readonly string[]): ParsedGitDiffArgs {
  // Git calls the external diff driver with a single argument (the path) and
  // sets `GIT_DIFF_PATH_COUNTER` when diffing an unmerged/conflicted entry
  // (e.g. `git diff --cached`). Direct CLI calls with one argument stay a usage error.
  if (rawArgs.length === 1 && Boolean(process.env.GIT_DIFF_PATH_COUNTER)) {
    return {
      input: {
        displayPath: rawArgs[0],
        oldPath: null,
        newPath: null,
        unmerged: true,
        geometry: false,
      },
      json: false,
      color: Boolean(process.stdout.isTTY),
    };
  }

  // Git's external diff invocation passes 7 or 9 fixed positional arguments and
  // no CLI options. Recognize it before flag parsing so a tracked file named
  // like an option (e.g. `--out=x.ifc`, `--json`, `--max-bytes`) is kept intact.
  const fromGit =
    (rawArgs.length === 7 || rawArgs.length === 9) &&
    HEX_OR_DOT_RE.test(rawArgs[2]) &&
    MODE_OR_DOT_RE.test(rawArgs[3]) &&
    HEX_OR_DOT_RE.test(rawArgs[5]) &&
    MODE_OR_DOT_RE.test(rawArgs[6]);
  if (fromGit) {
    const [displayPath, oldFile, oldHex, oldMode, newFile, newHex, newMode, renameTo] = rawArgs;
    return {
      input: {
        displayPath,
        renameTo: rawArgs.length === 9 ? renameTo : undefined,
        oldMode,
        newMode,
        oldPath: isGitNullPath(oldFile, oldHex, oldMode) ? null : oldFile,
        newPath: isGitNullPath(newFile, newHex, newMode) ? null : newFile,
        geometry: true,
        maxBytes: resolveMaxBytes(),
        maxEntities: resolveMaxEntities(),
      },
      json: false,
      color: Boolean(process.stdout.isTTY),
    };
  }

  const args = splitInlineValues(rawArgs, ['--max-bytes', '--max-entities']);
  const pos = positionals(args, VALUE_FLAGS);
  const json = hasFlag(args, '--json');
  const noGeometry = hasFlag(args, '--no-geometry');
  const forceColor = hasFlag(args, '--color');
  const noColor = hasFlag(args, '--no-color');
  const color = forceColor ? true : noColor ? false : Boolean(process.stdout.isTTY);

  const maxBytes = resolveMaxBytes(getFlag(args, '--max-bytes'));
  const maxEntities = resolveMaxEntities(getFlag(args, '--max-entities'));

  if (pos.length === 2) {
    const [oldFile, newFile] = pos;
    return {
      input: {
        displayPath: isGitNullPath(newFile) ? oldFile : newFile,
        oldPath: isGitNullPath(oldFile) ? null : oldFile,
        newPath: isGitNullPath(newFile) ? null : newFile,
        geometry: !noGeometry,
        maxBytes,
        maxEntities,
      },
      json,
      color,
    };
  }

  if (pos.length === 7 || pos.length === 9) {
    const [displayPath, oldFile, oldHex, oldMode, newFile, newHex, newMode, renameTo] = pos;
    if (
      !HEX_OR_DOT_RE.test(oldHex) ||
      !HEX_OR_DOT_RE.test(newHex) ||
      !MODE_OR_DOT_RE.test(oldMode) ||
      !MODE_OR_DOT_RE.test(newMode)
    ) {
      throw new GitIfcInputError(
        'usage',
        `Invalid Git external diff arguments.\n${USAGE}`,
      );
    }
    return {
      input: {
        displayPath,
        renameTo: pos.length === 9 ? renameTo : undefined,
        oldMode,
        newMode,
        oldPath: isGitNullPath(oldFile, oldHex, oldMode) ? null : oldFile,
        newPath: isGitNullPath(newFile, newHex, newMode) ? null : newFile,
        geometry: !noGeometry,
        maxBytes,
        maxEntities,
      },
      json,
      color,
    };
  }

  throw new GitIfcInputError('usage', `Expected 2 arguments or Git's 7 external-diff arguments, got ${pos.length}.\n${USAGE}`);
}

export async function gitDiffCommand(args: string[]): Promise<void> {
  // The engine's log lines go to stderr; stdout holds only the payload.
  routeConsoleDiagnosticsToStderr();
  try {
    const parsed = parseGitDiffArgs(args);
    const result = await runGitDiff(parsed.input);
    if (parsed.json) {
      printJson(result);
    } else {
      process.stdout.write(formatGitDiffReport(result, { color: parsed.color }));
    }
  } catch (error) {
    if (error instanceof GitIfcError) {
      process.stderr.write(`Error [git-diff/${error.code}]: ${sanitizeTerminalText(error.message)}\n`);
      process.exit(error.exitCode);
    }
    throw error;
  }
}
