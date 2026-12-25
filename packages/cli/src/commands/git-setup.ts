/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite git-setup` — Print (or with `--write`, apply) Git external diff
 * driver configuration for `.ifc` files.
 */

import { getFlag, hasFlag, positionals, printJson, splitInlineValues } from '../output.js';
import { GitIfcError, GitIfcInputError, sanitizeTerminalText } from '../git/errors.js';
import {
  formatGitSetupOutput,
  runGitSetup,
  type GitSetupOptions,
  type GitSetupScope,
} from '../git/git-setup-engine.js';

const USAGE =
  'Usage: ifc-lite git-setup [--write] [--force] [--local|--global] [--repo <dir>]\n' +
  '                          [--command <cmd>] [--attributes <path>] [--json]';

const VALUE_FLAGS = new Set(['--repo', '--command', '--attributes']);

export interface ParsedGitSetupArgs {
  readonly options: GitSetupOptions;
  readonly json: boolean;
}

/** Parse CLI argv for `ifc-lite git-setup`. */
export function parseGitSetupArgs(rawArgs: readonly string[]): ParsedGitSetupArgs {
  const args = splitInlineValues(rawArgs, ['--repo', '--command', '--attributes']);
  const pos = positionals(args, VALUE_FLAGS);
  if (pos.length > 0) {
    throw new GitIfcInputError('usage', `Unexpected positional argument "${pos[0]}".\n${USAGE}`);
  }

  const wantsGlobal = hasFlag(args, '--global');
  const wantsLocal = hasFlag(args, '--local');
  if (wantsGlobal && wantsLocal) {
    throw new GitIfcInputError('usage', 'Pass either --local or --global, not both.');
  }
  const scope: GitSetupScope = wantsGlobal ? 'global' : 'local';

  for (const flag of VALUE_FLAGS) {
    if (hasFlag(args, flag)) {
      const value = getFlag(args, flag);
      if (!value || value.startsWith('-')) {
        throw new GitIfcInputError('usage', `${flag} requires a value.`);
      }
    }
  }

  return {
    options: {
      write: hasFlag(args, '--write'),
      force: hasFlag(args, '--force'),
      scope,
      repoDir: getFlag(args, '--repo'),
      command: getFlag(args, '--command'),
      attributesPath: getFlag(args, '--attributes'),
    },
    json: hasFlag(args, '--json'),
  };
}

export async function gitSetupCommand(args: string[]): Promise<void> {
  try {
    const parsed = parseGitSetupArgs(args);
    const result = await runGitSetup(parsed.options);
    if (parsed.json) {
      printJson(result);
    } else {
      process.stdout.write(formatGitSetupOutput(result));
    }
  } catch (error) {
    if (error instanceof GitIfcError) {
      process.stderr.write(`Error [git-setup/${error.code}]: ${sanitizeTerminalText(error.message)}\n`);
      process.exit(error.exitCode);
    }
    throw error;
  }
}
