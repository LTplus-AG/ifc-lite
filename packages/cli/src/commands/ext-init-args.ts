/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fatal, positionals } from '../output.js';

/** `ext init` flags that take a value: the value is never the directory (`init --id my.ext dir`). */
const EXT_INIT_VALUE_FLAGS = new Set(['--id', '--name']);

/**
 * The directory `ext init` scaffolds into. A value flag given with no value is
 * refused: `ext init`'s flag reader treats a following `-…` token as no value,
 * so `--id --name Foo bundle` would otherwise scaffold `./Foo`.
 */
export function extInitTarget(args: readonly string[]): string {
  // Every occurrence: a repeated flag with no value would also shift the directory.
  args.forEach((arg, i) => {
    const value = args[i + 1];
    if (EXT_INIT_VALUE_FLAGS.has(arg) && (!value || value.startsWith('-'))) fatal(`${arg} needs a value`);
  });
  return positionals(args, EXT_INIT_VALUE_FLAGS)[0]
    || fatal('Usage: ifc-lite ext init <directory> [--id <id>] [--name <name>]');
}
