/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The strict options of the `param` commands: an unknown, empty or repeated one is refused. */

import { InputError } from '../param/json-input.js';
import { splitInlineValues } from '../output.js';

export interface Options<Flag extends string> {
  file: string;
  json: boolean;
  /** The values of a flag that takes a list. */
  list(flag: Flag): string[];
  value(flag: Flag): string | undefined;
  needed(flag: Flag): string;
}

/** Each of `listFlags` takes values separated by commas and may be repeated. `what` names the one file argument. */
export function parseOptions<Flag extends string>(args: readonly string[], valueFlags: readonly Flag[], listFlags: readonly Flag[], what: string): Options<Flag> {
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const files: string[] = [];
  let json = false;
  const given = splitInlineValues(args, valueFlags);
  for (let i = 0; i < given.length; i++) {
    const arg = given[i]!;
    if (arg === '--json') json = true;
    else if ((valueFlags as readonly string[]).includes(arg)) {
      const value = given[++i];
      if (value === undefined || value.trim() === '' || value.startsWith('--') || (arg === '--out' && value.startsWith('-'))) throw new InputError(`${arg} needs a value`);
      if ((listFlags as readonly string[]).includes(arg)) {
        const ids = value.split(',').map((id) => id.trim());
        if (ids.includes('')) throw new InputError(`${arg} contains an empty ID`);
        const list = lists.get(arg) ?? [];
        for (const id of ids) list.push(id);
        lists.set(arg, list);
      } else if (values.has(arg)) throw new InputError(`${arg} is given twice`);
      else values.set(arg, value);
    } else if (arg.startsWith('-')) throw new InputError(`unknown option ${arg}`);
    else files.push(arg);
  }
  if (files.length !== 1) throw new InputError(files.length === 0 ? `name the ${what}` : `one ${what} is read at a time, and there are ${files.length}`);
  return {
    file: files[0]!, json,
    list: (flag) => lists.get(flag) ?? [],
    value: (flag) => values.get(flag),
    needed: (flag) => values.get(flag) ?? (() => { throw new InputError(`${flag} is needed. See \`ifc-lite param --help\``); })(),
  };
}
