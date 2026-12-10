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
import { readdirSync } from 'node:fs';
import { mergeEnglishEntries } from './__tests__/merge-english';
import { isCatalogueRecord } from './catalogue-problems';

const CATALOGUES = new URL('./catalogues/', import.meta.url);

/** Keys whose `ifc-lite` is a value to type or a configured name, not the product's name. */
const CODE_NAME_KEYS = new Map<string, string>([
  ['chatByok.keyModal.walkthroughStep2CodeName', 'the name to give the new API key, typed by the user'],
  ['agentBridge.dialog.start', 'the MCP server entry named "ifc-lite" in an agent config'],
  ['agentBridge.failure.unreachable', 'the MCP server entry named "ifc-lite" in an agent config'],
]);

/** `ifc-lite` as a product name: not a package path or scope, not a CLI command, not part of a longer identifier. */
const PRODUCT_NAME = /(?<![@\w/.-])ifc-lite(?![\w/.-]| ext\b)/i;

async function loadEnglishCatalogues(): Promise<Record<string, unknown>> {
  const english: Record<string, unknown> = {};
  for (const file of readdirSync(CATALOGUES).filter((name) => name.endsWith('.en.ts')).sort()) {
    const module: Record<string, unknown> = await import(new URL(file, CATALOGUES).href);
    const catalogues = Object.values(module).filter(isCatalogueRecord);
    assert.ok(catalogues.length > 0, `${file}: expected an exported English catalogue`);
    for (const catalogue of catalogues) mergeEnglishEntries(english, catalogue, file);
  }
  return english;
}

const english = await loadEnglishCatalogues();

describe('the product name in English UI strings', () => {
  it('reads "IFClite", never "ifc-lite" or "IFC-Lite", outside code names', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(english)) {
      if (CODE_NAME_KEYS.has(key)) continue;
      const variants = isCatalogueRecord(value) ? Object.values(value) : [value];
      for (const text of variants) {
        assert.ok(typeof text === 'string', `${key}: expected an English string`);
        // A command line inside the value (npx, a CLI call) may name the package.
        const prose = text.replace(/npx [^'"`\s]+/g, '').replace(/`[^`]*`/g, '');
        if (PRODUCT_NAME.test(prose)) offenders.push(key);
      }
    }
    assert.deepEqual(offenders, [], 'spell the product "IFClite" in these strings');
  });

  it('every listed code-name key still exists', () => {
    for (const key of CODE_NAME_KEYS.keys()) assert.ok(Object.hasOwn(english, key), key);
  });
});
