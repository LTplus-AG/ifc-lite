// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Read, not `import ... with { type: 'json' }`: import attributes need Node
// 18.20+, and this package supports any Node >= 18.0. apps/server's
// config_tests.rs checks this list against the keys Config looks up.
const serverEnvVars = JSON.parse(
  readFileSync(fileURLToPath(new URL('../server-env-vars.json', import.meta.url)), 'utf8'),
) as { flags: string[]; envOnly: string[] };

/**
 * Command-line options for `ifc-lite-server start`, translated into the
 * environment variables the server binary reads.
 *
 * The server parses no configuration flags: everything it reads comes from
 * its environment (`apps/server/src/config.rs`). Flags used to be handed to
 * the binary verbatim, where they were silently ignored. Each option here is
 * its variable's name in kebab case (`--port` sets `PORT`,
 * `--ifc-mem-budget-mb` sets `IFC_MEM_BUDGET_MB`), so the mapping has exactly
 * one reading; a flag overrides the same variable already set in the
 * environment. Anything else is a usage error rather than being dropped.
 */

/** Variables the server reads that may be set from the command line. */
export const SERVER_ENV_VARS: readonly string[] = serverEnvVars.flags;

/**
 * Secrets are environment-only: a command line is visible to every user of
 * the machine (`ps`), and lands in shell history.
 */
const ENV_ONLY_VARS: readonly string[] = serverEnvVars.envOnly;

/** The one flag the server binary itself parses: its panic-strategy self-check. */
const BINARY_FLAGS = ['--panic-strategy-selftest'] as const;

/** A command line `start` cannot run with; the CLI prints it and exits 2. */
export class UsageError extends Error {
  override name = 'UsageError';
}

export interface ServerInvocation {
  /** Variables to set for the server, from the flags given. */
  env: Record<string, string>;
  /** Arguments for the binary itself (only {@link BINARY_FLAGS}). */
  binaryArgs: string[];
  /**
   * Set when `--help`/`-h` or `--version`/`-v` is reached in order. Arguments
   * before it are still validated, so `--port --version` reports the missing
   * port value instead of printing the version.
   */
  action?: 'help' | 'version';
}

const ACTION_FLAGS = new Map<string, 'help' | 'version'>([
  ['--help', 'help'],
  ['-h', 'help'],
  ['--version', 'version'],
  ['-v', 'version'],
]);

/** `--max-file-size-mb` for `MAX_FILE_SIZE_MB`. */
export function flagForEnvVar(name: string): string {
  return `--${name.toLowerCase().replace(/_/g, '-')}`;
}

const FLAG_TO_VAR = new Map<string, string>(SERVER_ENV_VARS.map((name) => [flagForEnvVar(name), name]));
const ENV_ONLY_FLAGS = new Map<string, string>(ENV_ONLY_VARS.map((name) => [flagForEnvVar(name), name]));

/**
 * Translate `start`'s arguments. Accepts `--flag value` and `--flag=value`;
 * throws {@link UsageError} for an unknown flag, a positional argument, a
 * missing or empty value, or a secret passed on the command line.
 */
export function parseServerArgs(args: readonly string[]): ServerInvocation {
  const env: Record<string, string> = {};
  const binaryArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const action = ACTION_FLAGS.get(arg);
    if (action) return { env, binaryArgs, action };
    if ((BINARY_FLAGS as readonly string[]).includes(arg)) {
      binaryArgs.push(arg);
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new UsageError(`Unexpected argument "${arg}". Server options are flags (--port 3001) or environment variables (PORT=3001).`);
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const secret = ENV_ONLY_FLAGS.get(flag);
    if (secret) {
      throw new UsageError(`${flag} is not accepted on the command line, where other users can read it. Set ${secret} in the environment instead.`);
    }
    const name = FLAG_TO_VAR.get(flag);
    if (!name) {
      throw new UsageError(`Unknown option "${flag}". Run "ifc-lite-server help" for the options the server reads.`);
    }
    let value: string | undefined;
    if (eq !== -1) {
      value = arg.slice(eq + 1);
    } else if (i + 1 < args.length && !args[i + 1].startsWith('--') && !ACTION_FLAGS.has(args[i + 1])) {
      // `-h`/`-v` after a flag are the help/version actions, not its value;
      // `--flag=-v` still sets a literal value.
      value = args[++i];
    }
    if (value === undefined || value === '') {
      throw new UsageError(`${flag} needs a value (${flag} <value> or ${flag}=<value>).`);
    }
    env[name] = value;
  }
  return { env, binaryArgs };
}
