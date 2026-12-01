/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The product is "IFClite" wherever a person reads its name. The lowercase
 * `ifc-lite` stays only where it is something to type or a code name: a
 * package (`@ifc-lite/…`, `ifc-lite/mcp`), a CLI command (`ifc-lite ext …`,
 * `npx …`), a domain, or the few keys listed below with their reason. This
 * scans every English UI catalogue so a new string cannot bring the old
 * spelling back.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const CATALOGUES = new URL('./catalogues/', import.meta.url).pathname;

/** Keys whose `ifc-lite` is a value to type or a configured name, not the product's name. */
const CODE_NAME_KEYS = new Map<string, string>([
  ['chatByok.keyModal.walkthroughStep2CodeName', 'the name to give the new API key, typed by the user'],
  ['agentBridge.dialog.start', 'the MCP server entry named "ifc-lite" in an agent config'],
  ['agentBridge.failure.unreachable', 'the MCP server entry named "ifc-lite" in an agent config'],
]);

/** `ifc-lite` as a product name: not a package path or scope, not a CLI command, not part of a longer identifier. */
const PRODUCT_NAME = /(?<![@\w/.-])ifc-lite(?![\w/.-]| ext\b)/;

function entries(source: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const keys = [...source.matchAll(/^\s*(['"])([\w.-]+)\1\s*:/gm)];
  keys.forEach((match, i) => {
    const end = i + 1 < keys.length ? keys[i + 1].index : source.length;
    out.push([match[2], source.slice(match.index + match[0].length, end)]);
  });
  return out;
}

describe('the product name in English UI strings', () => {
  it('reads "IFClite", never "ifc-lite", outside code names', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(CATALOGUES).filter((f) => f.endsWith('.en.ts'))) {
      for (const [key, value] of entries(readFileSync(CATALOGUES + file, 'utf8'))) {
        if (CODE_NAME_KEYS.has(key)) continue;
        // A command line inside the value (npx, a CLI call) may name the package.
        const prose = value.replace(/npx [^'"`\s]+/g, '').replace(/`[^`]*`/g, '');
        if (PRODUCT_NAME.test(prose)) offenders.push(`${file}: ${key}`);
      }
    }
    assert.deepEqual(offenders, [], 'spell the product "IFClite" in these strings');
  });

  it('every listed code-name key still exists', () => {
    const all = new Set(readdirSync(CATALOGUES).filter((f) => f.endsWith('.en.ts'))
      .flatMap((file) => entries(readFileSync(CATALOGUES + file, 'utf8')).map(([key]) => key)));
    for (const key of CODE_NAME_KEYS.keys()) assert.ok(all.has(key), key);
  });
});
