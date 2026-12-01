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
  for (const flag of EXT_INIT_VALUE_FLAGS) {
    const index = args.indexOf(flag);
    const value = index === -1 ? 'absent' : args[index + 1];
    if (!value || value.startsWith('-')) fatal(`${flag} needs a value`);
  }
  return positionals(args, EXT_INIT_VALUE_FLAGS)[0]
    || fatal('Usage: ifc-lite ext init <directory> [--id <id>] [--name <name>]');
}
